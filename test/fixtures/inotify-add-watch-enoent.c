#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <unistd.h>

int inotify_add_watch(int fd, const char *pathname, uint32_t mask) {
  static int (*real_inotify_add_watch)(int, const char *, uint32_t) = NULL;
  static int injected = 0;

  if (real_inotify_add_watch == NULL) {
    real_inotify_add_watch = dlsym(RTLD_NEXT, "inotify_add_watch");
  }

  const char *target = getenv("PARCEL_WATCHER_TEST_VANISH_PATH");
  if (!injected && target != NULL && strcmp(pathname, target) == 0) {
    injected = 1;
    if (rmdir(pathname) == 0) {
      errno = ENOENT;
      return -1;
    }
  }

  if (real_inotify_add_watch == NULL) {
    errno = ENOSYS;
    return -1;
  }

  return real_inotify_add_watch(fd, pathname, mask);
}
