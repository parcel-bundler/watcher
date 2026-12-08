#ifndef PROMISE_RUNNER_H
#define PROMISE_RUNNER_H

#include <node_api.h>
#include "wasm/include.h"
#include <napi.h>

using namespace Napi;

class PromiseRunner {
public:
  const Env env;

  PromiseRunner(Env env)
    : env(env), deferred(nullptr), promise(nullptr), work(nullptr) {
    napi_status status = napi_create_promise(env, &deferred, &promise);
    if (status != napi_ok) {
      deferred = nullptr;
      promise = nullptr;
      throwLastError(env);
      return;
    }

    status = napi_create_async_work(env, nullptr, env.Undefined(),
                                    onExecute, onWorkComplete, this, &work);
    if (status != napi_ok) {
      work = nullptr;
      throwLastError(env);
    }
  }

  virtual ~PromiseRunner() {}

  Value queue() {
    Env localEnv = env;
    napi_value res = promise;
    if (work) {
      napi_status status = napi_queue_async_work(localEnv, work);
      if (status != napi_ok) {
        napi_delete_async_work(localEnv, work);
        work = nullptr;
        rejectWithLastError();
        delete this;
      }
    } else {
      delete this;
    }

    return res ? Value(localEnv, res) : localEnv.Undefined();
  }

private:
  napi_deferred deferred;
  napi_value promise;
  napi_async_work work;
  std::string error;

  static void throwLastError(Env env) {
    const napi_extended_error_info *error_info = nullptr;
    napi_get_last_error_info(env, &error_info);
    if (error_info && error_info->error_message) {
      Error::New(env, error_info->error_message).ThrowAsJavaScriptException();
    } else {
      Error::New(env).ThrowAsJavaScriptException();
    }
  }

  static void onExecute(napi_env env, void *this_pointer) {
    PromiseRunner* self = (PromiseRunner*) this_pointer;
    try {
      self->execute();
    } catch (std::exception &err) {
      self->error = err.what();
    }
  }

  static void onWorkComplete(napi_env env, napi_status status, void *this_pointer) {
    PromiseRunner* self = (PromiseRunner*) this_pointer;
    napi_status deleteStatus = napi_ok;
    if (self->work != nullptr) {
      deleteStatus = napi_delete_async_work(env, self->work);
      self->work = nullptr;
    }

    if (status == napi_cancelled) {
      delete self;
      return;
    }

    napi_handle_scope scope = nullptr;
    if (napi_open_handle_scope(env, &scope) != napi_ok) {
      delete self;
      return;
    }

    if (status == napi_ok && deleteStatus == napi_ok) {
      if (self->error.size() == 0) {
        self->onOK();
      } else {
        self->reject(self->error.c_str());
      }
    } else {
      self->rejectWithLastError();
    }

    napi_close_handle_scope(env, scope);
    delete self;
  }

  virtual void execute() {}
  virtual napi_status getResult(napi_value *result) {
    return napi_get_null(env, result);
  }

  void onOK() {
    if (deferred == nullptr) {
      return;
    }

    napi_value result = nullptr;
    if (getResult(&result) == napi_ok) {
      napi_resolve_deferred(env, deferred, result);
    }
    deferred = nullptr;
  }

  void reject(const char *message) {
    if (deferred == nullptr) {
      return;
    }

    napi_value msg = nullptr;
    napi_value err = nullptr;
    const char *text = message ? message : "";
    if (napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &msg) == napi_ok &&
        napi_create_error(env, nullptr, msg, &err) == napi_ok) {
      napi_reject_deferred(env, deferred, err);
    }
    deferred = nullptr;
  }

  void rejectWithLastError() {
    const napi_extended_error_info *error_info = nullptr;
    napi_get_last_error_info(env, &error_info);
    reject(error_info ? error_info->error_message : nullptr);
  }
};

#endif
