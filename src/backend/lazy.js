'use strict';
// require() on first use. Each OS's build leaves out the other OS's modules
// (package.json build.win.files / build.linux.files), so those may only be
// loaded where they exist: a module wrapped here is read the first time one
// of its exports is used, which only ever happens on its own OS.
//   const linuxProcs = lazy(() => require('./linux-procs.js'));
module.exports = function lazy(load) {
  let mod = null;
  const get = () => mod || (mod = load());
  return new Proxy({}, {
    get: (_, key) => get()[key],
    has: (_, key) => key in get(),
  });
};
