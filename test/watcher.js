const assert = require('assert');
const fs = require('fs-extra');
const path = require('path');
const {execSync} = require('child_process');
const {Worker} = require('worker_threads');

let watcher, watcherNative;

let backends = [];
if (process.platform === 'darwin') {
  backends = ['fs-events', 'kqueue', 'watchman'];
} else if (process.platform === 'linux') {
  backends = ['inotify', 'watchman'];
} else if (process.platform === 'win32') {
  backends = ['windows', 'watchman'];
} else if (process.platform === 'freebsd') {
  backends = ['kqueue'];
}

if (process.env.TEST_WASM) {
  backends = ['wasm'];
}

describe('watcher', () => {
  backends.forEach((backend) => {
    describe(backend, () => {
      let tmpDir;
      let cbs = [];
      let subscribed = false;
      let nextEvent = () => {
        return new Promise((resolve) => {
          cbs.push(resolve);
        });
      };

      let fn = (err, events) => {
        if (err) {
          throw err;
        }

        setImmediate(() => {
          for (let cb of cbs) {
            cb(events);
          }

          cbs = [];
        });
      };

      let c = 0;
      const getFilename = (...dir) =>
        path.join(
          tmpDir,
          ...dir,
          `test${c++}${Math.random().toString(31).slice(2)}`,
        );
      let ignoreDir, ignoreFile, ignoreGlobDir, fileToRename, dirToRename, sub;

      before(async () => {
        if (backend === 'wasm') {
          watcher = await import('../wasm/index.mjs');
        } else {
          if (!watcherNative) {
            watcherNative = require('../');
          }
          watcher = watcherNative;
        }

        tmpDir = path.join(
          fs.realpathSync(require('os').tmpdir()),
          Math.random().toString(31).slice(2),
        );
        fs.mkdirpSync(tmpDir);
        ignoreDir = getFilename();
        ignoreFile = getFilename();
        ignoreGlobDir = getFilename();
        const ignoreGlobDirName = path.basename(ignoreGlobDir);
        await fs.mkdir(ignoreGlobDir);
        await fs.mkdir(path.join(ignoreGlobDir, 'ignore'));
        await fs.mkdir(path.join(ignoreGlobDir, 'erongi'));
        await fs.mkdir(path.join(ignoreGlobDir, 'erongi', 'deep'));
        fileToRename = getFilename();
        dirToRename = getFilename();
        fs.writeFileSync(fileToRename, 'hi');
        fs.mkdirpSync(dirToRename);
        await new Promise((resolve) => setTimeout(resolve, 100));
        sub = await watcher.subscribe(tmpDir, fn, {
          backend,
          ignore: [
            ignoreDir,
            ignoreFile,
            `${ignoreGlobDirName}/*.ignore`,
            `${ignoreGlobDirName}/ignore/**`,
            `${ignoreGlobDirName}/[a-e]?on(g|l)i/**`,
          ],
        });
      });

      after(async () => {
        await sub.unsubscribe();
      });

      describe('files', () => {
        it('should emit when a file is created', async () => {
          let f = getFilename();
          fs.writeFile(f, 'hello world');
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f}]);
        });

        it('should emit when a file is updated', async () => {
          let f = getFilename();
          fs.writeFile(f, 'hello world');
          await nextEvent();

          fs.writeFile(f, 'hi');
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'update', path: f}]);
        });

        it('should emit when a file is renamed', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.rename(f1, f2);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'delete', path: f1},
            {type: 'create', path: f2},
          ]);
        });

        it('should emit when an existing file is renamed', async () => {
          let f2 = getFilename();
          fs.rename(fileToRename, f2);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'delete', path: fileToRename},
            {type: 'create', path: f2},
          ]);
        });

        it('should emit when a file is renamed only changing case', async () => {
          if (backend === 'wasm') {
            // WASM backend doesn't handle macOS case-insensitive filesystem.
            return;
          }

          let f1 = getFilename();
          let f2 = path.join(path.dirname(f1), path.basename(f1).toUpperCase());
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.rename(f1, f2);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'create', path: f2},
            {type: 'delete', path: f1},
          ]);
        });

        it('should emit when a file is deleted', async () => {
          let f = getFilename();
          fs.writeFile(f, 'hello world');
          await nextEvent();

          fs.unlink(f);
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'delete', path: f}]);
        });
      });

      describe('directories', () => {
        it('should emit when a directory is created', async () => {
          let f = getFilename();
          fs.mkdir(f);
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f}]);
        });

        it('should emit when a directory is renamed', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.mkdir(f1);
          await nextEvent();

          fs.rename(f1, f2);
          let res = await nextEvent();

          assert.deepEqual(res, [
            {type: 'delete', path: f1},
            {type: 'create', path: f2},
          ]);
        });

        it('should emit when an existing directory is renamed', async () => {
          let f2 = getFilename();
          fs.rename(dirToRename, f2);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'create', path: f2},
            {type: 'delete', path: dirToRename},
          ]);
        });

        it('should emit when a directory is deleted', async () => {
          let f = getFilename();
          fs.mkdir(f);
          await nextEvent();

          fs.remove(f);
          let res = await nextEvent();

          assert.deepEqual(res, [{type: 'delete', path: f}]);
        });

        it('should handle when the directory to watch is deleted', async () => {
          if (backend === 'watchman' || backend === 'wasm') {
            // Watchman doesn't handle this correctly
            return;
          }

          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          let sub = await watcher.subscribe(dir, fn, {backend});

          try {
            fs.remove(dir);
            let res = await nextEvent();
            assert.deepEqual(res, [{type: 'delete', path: dir}]);

            fs.mkdirp(dir);
            res = await Promise.race([
              new Promise((resolve) => setTimeout(resolve, 100)),
              nextEvent(),
            ]);
            assert.equal(res, undefined);
          } finally {
            await sub.unsubscribe();
          }
        });
      });

      describe('sub-files', () => {
        it('should emit when a sub-file is created', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.writeFile(f2, 'hello world');
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f2}]);
        });

        it('should emit when a sub-file is updated', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.writeFile(f2, 'hello world');
          await nextEvent();

          fs.writeFile(f2, 'hi');
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'update', path: f2}]);
        });

        it('should emit when a sub-file is renamed', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          let f3 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.writeFile(f2, 'hello world');
          await nextEvent();

          fs.rename(f2, f3);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'delete', path: f2},
            {type: 'create', path: f3},
          ]);
        });

        it('should emit when a sub-file is deleted', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.writeFile(f2, 'hello world');
          await nextEvent();

          fs.unlink(f2);
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'delete', path: f2}]);
        });
      });

      describe('sub-directories', () => {
        it('should emit when a sub-directory is created', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.mkdir(f2);
          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f2}]);
        });

        it('should emit when a sub-directory is renamed', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          let f3 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.mkdir(f2);
          await nextEvent();

          fs.rename(f2, f3);
          let res = await nextEvent();

          assert.deepEqual(res, [
            {type: 'delete', path: f2},
            {type: 'create', path: f3},
          ]);
        });

        it('should emit when a sub-directory is deleted with files inside', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(f1));
          fs.mkdir(f1);
          await nextEvent();

          fs.writeFile(f2, 'hello world');
          await nextEvent();

          fs.remove(f1);
          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'delete', path: f1},
            {type: 'delete', path: f2},
          ]);
        });

        it('should emit when a sub-directory is deleted with directories inside', async () => {
          if (backend === 'watchman' || backend === 'wasm') {
            // It seems that watchman emits the second delete event before the
            // first create event when rapidly renaming a directory and one of
            // its child so our test is failing in that case.
            return;
          }

          let base = getFilename();
          await fs.mkdir(base);
          await nextEvent();

          let getPath = (p) => path.join(base, p);

          await fs.mkdir(getPath('dir'));
          await nextEvent();
          await fs.mkdir(getPath('dir/subdir'));
          await nextEvent();

          await fs.rename(getPath('dir'), getPath('dir2'));
          await fs.rename(getPath('dir2/subdir'), getPath('dir2/subdir2'));

          let res = await nextEvent();
          if (backend === 'kqueue') {
            // Order is slightly different.
            assert.deepEqual(res, [
              {type: 'delete', path: getPath('dir')},
              {type: 'delete', path: getPath('dir/subdir')},
              {type: 'create', path: getPath('dir2')},
              {type: 'create', path: getPath('dir2/subdir2')},
            ]);
          } else {
            assert.deepEqual(res, [
              {type: 'delete', path: getPath('dir')},
              {type: 'create', path: getPath('dir2')},
              {type: 'delete', path: getPath('dir2/subdir')},
              {type: 'create', path: getPath('dir2/subdir2')},
            ]);
          }
        });
      });

      describe('symlinks', () => {
        it('should emit when a symlink is created', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.symlink(f1, f2);

          let res = await nextEvent();
          if (backend === 'wasm') {
            res = res.filter((e) => e.type === 'create');
          }
          assert.deepEqual(res, [{type: 'create', path: f2}]);
        });

        it('should emit when a symlink is updated', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.symlink(f1, f2);
          await nextEvent();

          fs.writeFile(f2, 'hi');

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'update', path: f1}]);
        });

        it('should emit when a symlink is renamed', async () => {
          if (backend === 'wasm') {
            return;
          }
          let f1 = getFilename();
          let f2 = getFilename();
          let f3 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.symlink(f1, f2);
          await nextEvent();

          fs.rename(f2, f3);

          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'delete', path: f2},
            {type: 'create', path: f3},
          ]);
        });

        it('should emit when a symlink is deleted', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          fs.symlink(f1, f2);
          await nextEvent();

          fs.unlink(f2);

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'delete', path: f2}]);
        });

        it('should not crash when a folder symlink is created', async () => {
          let f1 = getFilename();
          let f2 = getFilename();
          fs.mkdir(f1);
          await nextEvent();

          fs.symlink(f1, f2);
          await nextEvent();

          fs.unlink(f2);

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'delete', path: f2}]);
        });
      });

      describe('rapid changes', () => {
        it('should coalese create and update events', async () => {
          if (backend === 'wasm') {
            return;
          }
          let f1 = getFilename();
          await fs.writeFile(f1, 'hello world');
          fs.writeFile(f1, 'updated');

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f1}]);
        });

        it('should coalese delete and create events into a single update event', async () => {
          if (backend === 'watchman' && process.platform === 'linux') {
            // It seems that watchman on Linux emits a single event
            // when rapidly deleting and creating a file so our event
            // coalescing is not working in that case
            // https://github.com/parcel-bundler/watcher/pull/84#issuecomment-981117725
            // https://github.com/facebook/watchman/issues/980
            return;
          }

          let f1 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          await fs.unlink(f1);
          fs.writeFile(f1, 'hello world again');

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'update', path: f1}]);
        });

        if (backend !== 'fs-events' && backend !== 'wasm') {
          it('should ignore files that are created and deleted rapidly', async () => {
            let f1 = getFilename();
            let f2 = getFilename();
            await fs.writeFile(f1, 'hello world');
            await fs.writeFile(f2, 'hello world');
            fs.unlink(f2);

            let res = await nextEvent();
            assert.deepEqual(res, [{type: 'create', path: f1}]);
          });

          it('should coalese create and rename events', async () => {
            let f1 = getFilename();
            let f2 = getFilename();
            await fs.writeFile(f1, 'hello world');
            fs.rename(f1, f2);

            let res = await nextEvent();
            if (backend === 'kqueue') {
              // kqueue delivers events so fast that the original writeFile
              // doesn't get coalesced with the renames.
              assert(res.find((v) => v.type === 'create' && v.path === f2));
            } else {
              assert.deepEqual(res, [{type: 'create', path: f2}]);
            }
          });

          it('should coalese multiple rename events', async () => {
            let f1 = getFilename();
            let f2 = getFilename();
            let f3 = getFilename();
            let f4 = getFilename();
            await fs.writeFile(f1, 'hello world');
            await fs.rename(f1, f2);
            await fs.rename(f2, f3);
            fs.rename(f3, f4);

            let res = await nextEvent();
            if (backend === 'kqueue') {
              // kqueue delivers events so fast that the original writeFile
              // doesn't get coalesced with the renames.
              assert(res.find((v) => v.type === 'create' && v.path === f4));
            } else {
              assert.deepEqual(res, [{type: 'create', path: f4}]);
            }
          });
        }

        it('should coalese multiple update events', async () => {
          let f1 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          await fs.writeFile(f1, 'update');
          await fs.writeFile(f1, 'update2');
          fs.writeFile(f1, 'update3');

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'update', path: f1}]);
        });

        it('should coalese update and delete events', async () => {
          let f1 = getFilename();
          fs.writeFile(f1, 'hello world');
          await nextEvent();

          await fs.writeFile(f1, 'update');
          fs.unlink(f1);

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'delete', path: f1}]);
        });
      });

      describe('multiple', () => {
        it('should support multiple watchers for the same directory', async () => {
          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          function listen() {
            return new Promise(async (resolve) => {
              let sub = await watcher.subscribe(
                dir,
                async (err, events) => {
                  setImmediate(async () => {
                    await sub.unsubscribe();

                    resolve(events);
                  });
                },
                {backend},
              );
            });
          }

          let l1 = listen();
          let l2 = listen();
          await new Promise((resolve) => setTimeout(resolve, 100));

          fs.writeFile(path.join(dir, 'test1.txt'), 'test1');

          let res = await Promise.all([l1, l2]);
          assert.deepEqual(res, [
            [{type: 'create', path: path.join(dir, 'test1.txt')}],
            [{type: 'create', path: path.join(dir, 'test1.txt')}],
          ]);
        });

        it('should support multiple watchers for the same directory with different ignore paths', async () => {
          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          function listen(ignore) {
            return new Promise(async (resolve) => {
              let sub = await watcher.subscribe(
                dir,
                async (err, events) => {
                  setImmediate(async () => {
                    await sub.unsubscribe();

                    resolve(events);
                  });
                },
                {backend, ignore},
              );
            });
          }

          let l1 = listen([path.join(dir, 'test1.txt')]);
          let l2 = listen([path.join(dir, 'test2.txt')]);
          await new Promise((resolve) => setTimeout(resolve, 100));

          fs.writeFile(path.join(dir, 'test1.txt'), 'test1');
          fs.writeFile(path.join(dir, 'test2.txt'), 'test1');

          let res = await Promise.all([l1, l2]);
          assert.deepEqual(res, [
            [{type: 'create', path: path.join(dir, 'test2.txt')}],
            [{type: 'create', path: path.join(dir, 'test1.txt')}],
          ]);
        });

        it('should support multiple watchers for different directories', async () => {
          let dir1 = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          let dir2 = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir1);
          fs.mkdirpSync(dir2);
          await new Promise((resolve) => setTimeout(resolve, 100));

          function listen(dir) {
            return new Promise(async (resolve) => {
              let sub = await watcher.subscribe(
                dir,
                async (err, events) => {
                  setImmediate(async () => {
                    await sub.unsubscribe();

                    resolve(events);
                  });
                },
                {backend},
              );
            });
          }

          let l1 = listen(dir1);
          let l2 = listen(dir2);
          await new Promise((resolve) => setTimeout(resolve, 100));

          fs.writeFile(path.join(dir1, 'test1.txt'), 'test1');
          fs.writeFile(path.join(dir2, 'test1.txt'), 'test1');

          let res = await Promise.all([l1, l2]);
          assert.deepEqual(res, [
            [{type: 'create', path: path.join(dir1, 'test1.txt')}],
            [{type: 'create', path: path.join(dir2, 'test1.txt')}],
          ]);
        });

        it('should work when getting events since a snapshot on an already watched directory', async () => {
          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          let snapshot = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          function listen(dir) {
            return new Promise(async (resolve) => {
              let sub = await watcher.subscribe(
                dir,
                (err, events) => {
                  setImmediate(() => resolve([events, sub]));
                },
                {backend},
              );
            });
          }

          let l = listen(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          await fs.writeFile(path.join(dir, 'test1.txt'), 'hello1');
          await new Promise((resolve) => setTimeout(resolve, 100));

          await watcher.writeSnapshot(dir, snapshot, {backend});
          await new Promise((resolve) => setTimeout(resolve, 1000));

          await fs.writeFile(path.join(dir, 'test2.txt'), 'hello2');
          await new Promise((resolve) => setTimeout(resolve, 100));

          let [watched, sub] = await l;
          assert.deepEqual(watched, [
            {type: 'create', path: path.join(dir, 'test1.txt')},
          ]);

          let since = await watcher.getEventsSince(dir, snapshot, {backend});
          assert.deepEqual(since, [
            {type: 'create', path: path.join(dir, 'test2.txt')},
          ]);

          await sub.unsubscribe();
        });
      });

      describe('errors', () => {
        it('should error if the watched directory does not exist', async () => {
          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );

          let threw = false;
          try {
            await watcher.subscribe(
              dir,
              (err, events) => {
                assert(false, 'Should not get here');
              },
              {backend},
            );
          } catch (err) {
            threw = true;
          }

          assert(threw, 'did not throw');
        });

        it('should error if the watched path is not a directory', async () => {
          if (backend === 'watchman' && process.platform === 'win32') {
            // There is a bug in watchman on windows where the `watch` command hangs if the path is not a directory.
            return;
          }

          let file = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.writeFileSync(file, 'test');

          let threw = false;
          try {
            await watcher.subscribe(
              file,
              (err, events) => {
                assert(false, 'Should not get here');
              },
              {backend},
            );
          } catch (err) {
            threw = true;
          }

          assert(threw, 'did not throw');
        });

        if (backend === 'windows') {
          // A subscription was freed while its ReadDirectoryChangesW was still
          // pending, and its completion routine then ran on freed memory. Runs
          // in a child process so a crash fails this test instead of mocha.
          it('should not crash when unsubscribing while a read is pending', function () {
            this.timeout(120000);
            const script = `
              const fs = require('fs');
              const path = require('path');
              const watcher = require(${JSON.stringify(
                path.resolve(__dirname, '..'),
              )});
              const dir = ${JSON.stringify(tmpDir)};
              (async () => {
                const anchor = path.join(dir, 'unsub-pending-anchor');
                fs.mkdirSync(anchor);
                const anchorSub = await watcher.subscribe(anchor, () => {}, {backend: 'windows'});
                for (let i = 0; i < 300; i++) {
                  const root = path.join(dir, 'unsub-pending-' + i);
                  fs.mkdirSync(root);
                  const sub = await watcher.subscribe(root, () => {}, {backend: 'windows'});
                  fs.writeFileSync(path.join(root, 'file'), 'x');
                  await new Promise((resolve) => setTimeout(resolve, 2));
                  await sub.unsubscribe();
                  // Reuse the freed memory so a dangling read is noticed.
                  const junk = [];
                  for (let k = 0; k < 200; k++) junk.push(Buffer.alloc(1024 * 1024 + k * 64, 7));
                }
                await anchorSub.unsubscribe();
              })().then(
                () => process.exit(0),
                (err) => { console.error(err); process.exit(2); },
              );
            `;
            const res = require('child_process').spawnSync(
              process.execPath,
              ['-e', script],
              {
                encoding: 'utf8',
              },
            );
            assert.equal(
              res.status,
              0,
              `child exited with ${res.status} ${res.signal || ''}\n${
                res.stderr
              }`,
            );
          });

          // When the watched root is deleted while events are pending, the
          // backend thread reports an error and tears down the subscription
          // itself. That path must neither crash nor hang.
          it('should not crash when the watched directory is deleted under load', function () {
            this.timeout(120000);
            const script = `
              const fs = require('fs');
              const path = require('path');
              const watcher = require(${JSON.stringify(
                path.resolve(__dirname, '..'),
              )});
              const dir = ${JSON.stringify(tmpDir)};
              (async () => {
                const end = Date.now() + 8000;
                let n = 0;
                await Promise.all([0, 1, 2, 3].map(async (id) => {
                  while (Date.now() < end) {
                    const root = path.join(dir, 'root-delete-' + id + '-' + n++);
                    for (let k = 0; k < 10; k++) {
                      fs.mkdirSync(path.join(root, 'd' + k), {recursive: true});
                      for (let j = 0; j < 30; j++) fs.writeFileSync(path.join(root, 'd' + k, 'f' + j), 'x');
                    }
                    const sub = await watcher.subscribe(root, () => {}, {backend: 'windows'});
                    const churn = Promise.all(Array.from({length: 200}, (_, j) =>
                      fs.promises.writeFile(path.join(root, 'd0', 'c' + j), 'y').catch(() => {})));
                    await fs.promises.rm(root, {recursive: true, force: true, maxRetries: 3});
                    await churn;
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    await sub.unsubscribe();
                  }
                }));
              })().then(
                () => process.exit(0),
                (err) => { console.error(err); process.exit(2); },
              );
            `;
            const res = require('child_process').spawnSync(
              process.execPath,
              ['-e', script],
              {
                encoding: 'utf8',
                timeout: 60000,
              },
            );
            assert.equal(
              res.status,
              0,
              `child exited with ${res.status} ${res.signal || ''}\n${
                res.stderr
              }`,
            );
          });
        }
      });

      if (backend !== 'wasm') {
        describe('worker threads', () => {
          it('should support worker threads', async function () {
            let worker = new Worker(
              `
              const {parentPort} = require('worker_threads');
              const {tmpDir, backend, modulePath} = require('worker_threads').workerData;
              const watcher = require(modulePath);
              async function run() {
                let sub = await watcher.subscribe(tmpDir, async (err, events) => {
                  await sub.unsubscribe();
                  parentPort.postMessage('success');
                }, {backend});
                parentPort.postMessage('ready');
              }

              run();
            `,
              {
                eval: true,
                workerData: {
                  tmpDir,
                  backend,
                  modulePath: require.resolve('../'),
                },
              },
            );

            await new Promise((resolve, reject) => {
              worker.once('message', resolve);
              worker.once('error', reject);
            });

            let workerPromise = new Promise((resolve, reject) => {
              worker.once('message', resolve);
              worker.once('error', reject);
            });

            let f = getFilename();
            fs.writeFile(f, 'hello world');
            let [res] = await Promise.all([nextEvent(), workerPromise]);
            assert.deepEqual(res, [{type: 'create', path: f}]);

            await worker.terminate();
          });
        });
      }

      describe('ignore', () => {
        it('should ignore a directory', async () => {
          let f1 = getFilename();
          let f2 = getFilename(path.basename(ignoreDir));
          await fs.mkdir(ignoreDir);

          fs.writeFile(f1, 'hello');
          fs.writeFile(f2, 'sup');

          let res = await nextEvent();
          assert.deepEqual(res, [{type: 'create', path: f1}]);
        });

        it('should ignore a file', async () => {
          let f1 = getFilename();

          fs.writeFile(f1, 'hello');
          fs.writeFile(ignoreFile, 'sup');

          let res = await nextEvent();
          if (backend === 'wasm') {
            res = res.filter((e) => e.type === 'create');
          }
          assert.deepEqual(res, [{type: 'create', path: f1}]);
        });

        it('should ignore globs', async () => {
          if (backend === 'wasm') {
            return;
          }
          fs.writeFile(path.join(ignoreGlobDir, 'test.txt'), 'hello');
          fs.writeFile(path.join(ignoreGlobDir, 'test.ignore'), 'hello');
          fs.writeFile(path.join(ignoreGlobDir, 'ignore', 'test.txt'), 'hello');
          fs.writeFile(
            path.join(ignoreGlobDir, 'ignore', 'test.ignore'),
            'hello',
          );
          fs.writeFile(path.join(ignoreGlobDir, 'erongi', 'test.txt'), 'hello');
          fs.writeFile(
            path.join(ignoreGlobDir, 'erongi', 'deep', 'test.txt'),
            'hello',
          );

          let res = await nextEvent();
          assert.deepEqual(res, [
            {type: 'create', path: path.join(ignoreGlobDir, 'test.txt')},
          ]);
        });

        it('should ignore regex patterns', async () => {
          if (backend === 'wasm') {
            return;
          }
          let dir = path.join(
            fs.realpathSync(require('os').tmpdir()),
            Math.random().toString(31).slice(2),
          );
          fs.mkdirpSync(dir);
          await new Promise((resolve) => setTimeout(resolve, 100));

          let events = [];
          let sub = await watcher.subscribe(
            dir,
            (err, e) => events.push(...e),
            {backend, ignore: [/.*\.ignore$/, /node_modules/]},
          );

          try {
            fs.mkdirpSync(path.join(dir, 'node_modules', 'pkg'));
            fs.writeFile(path.join(dir, 'test.txt'), 'hello');
            fs.writeFile(path.join(dir, 'test.ignore'), 'hello');
            fs.writeFile(
              path.join(dir, 'node_modules', 'pkg', 'index.js'),
              'hello',
            );
            await new Promise((resolve) => setTimeout(resolve, 500));
          } finally {
            await sub.unsubscribe();
          }

          assert.deepEqual(events, [
            {type: 'create', path: path.join(dir, 'test.txt')},
          ]);
        });

        it('should throw when a regex with flags is passed in ignore', async () => {
          await assert.rejects(
            watcher.subscribe(tmpDir, () => {}, {backend, ignore: [/foo/i]}),
            /Flags are not supported/,
          );
        });
      });
    });
  });

  if (backends.includes('watchman')) {
    describe('watchman errors', () => {
      it('should emit an error when watchman dies', async () => {
        let dir = path.join(
          fs.realpathSync(require('os').tmpdir()),
          Math.random().toString(31).slice(2),
        );
        fs.mkdirpSync(dir);
        await new Promise((resolve) => setTimeout(resolve, 100));

        let p = new Promise((resolve) => {
          watcher.subscribe(
            dir,
            (err, events) => {
              setImmediate(() => resolve(err));
            },
            {backend: 'watchman'},
          );
        });

        execSync('watchman shutdown-server');

        let err = await p;
        assert(err, 'No error was emitted');
      });
    });
  }
});
