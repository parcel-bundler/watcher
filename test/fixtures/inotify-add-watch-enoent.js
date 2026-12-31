const assert = require('assert');
const fs = require('fs');
const path = require('path');
const watcher = require(process.env.PARCEL_WATCHER_TEST_MODULE);

const waitFor = async (predicate, callbackError) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (callbackError.error) {
      throw callbackError.error;
    }
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for the expected watcher event');
};

const runDescendantRace = async () => {
  const root = process.env.PARCEL_WATCHER_TEST_ROOT;
  const healthyRoot = process.env.PARCEL_WATCHER_TEST_HEALTHY_ROOT;
  const vanished = process.env.PARCEL_WATCHER_TEST_VANISH_PATH;
  const events = [];
  const healthyEvents = [];
  const callbackError = {error: null};
  const collect = (target) => (err, changes) => {
    if (err) {
      callbackError.error = err;
    } else {
      target.push(...changes);
    }
  };

  let healthySub;
  let sub;
  try {
    // Keep a second subscription alive on the same inotify backend.
    healthySub = await watcher.subscribe(
      healthyRoot,
      collect(healthyEvents),
      {backend: 'inotify'},
    );
    sub = await watcher.subscribe(root, collect(events), {backend: 'inotify'});

    assert.strictEqual(
      fs.existsSync(vanished),
      false,
      'the preload fixture did not remove the target directory',
    );

    fs.mkdirSync(vanished);
    await waitFor(
      () => events.some((event) => event.type === 'create' && event.path === vanished),
      callbackError,
    );

    const file = path.join(vanished, 'after-recovery.txt');
    fs.writeFileSync(file, 'still watching');
    await waitFor(
      () => events.some((event) => event.type === 'create' && event.path === file),
      callbackError,
    );

    const healthyFile = path.join(healthyRoot, 'still-watched.txt');
    fs.writeFileSync(healthyFile, 'healthy subscription');
    await waitFor(
      () => healthyEvents.some((event) => event.type === 'create' && event.path === healthyFile),
      callbackError,
    );
  } finally {
    if (sub) {
      await sub.unsubscribe();
    }
    if (healthySub) {
      await healthySub.unsubscribe();
    }
  }
};

const runRootFailure = async () => {
  const root = process.env.PARCEL_WATCHER_TEST_ROOT;
  await assert.rejects(
    watcher.subscribe(root, () => {}, {backend: 'inotify'}),
    undefined,
    'the requested root must still fail when it disappears during watch setup',
  );
  assert.strictEqual(
    fs.existsSync(root),
    false,
    'the preload fixture did not remove the requested root',
  );
};

(async () => {
  if (process.env.PARCEL_WATCHER_TEST_MODE === 'descendant') {
    await runDescendantRace();
  } else if (process.env.PARCEL_WATCHER_TEST_MODE === 'root') {
    await runRootFailure();
  } else {
    throw new Error('Unknown regression test mode');
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
