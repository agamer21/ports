/* AG Arcade save helper for the Unity ports.
 *
 * 1. Unity names its IndexedDB save folder /idbfs/<md5 of the game's address>. These games moved
 *    from /assets/arcade/ports/<game> to /ports/<game> on 2026-12-11, so an existing save is
 *    copied to the new folder once (the old copy is kept).
 * 2. Subway Surfers: coins and keys are topped up (TOP_UP) on every load ("infinite" coins and keys).
 *    The save is [int32 20][SHA-1 of bytes 28..end][int32 BSON length][BSON]; the checksum is recomputed.
 *    On a first visit there is no save yet: the helper waits for the game to write one, tops it up
 *    and reloads the page once (sessionStorage flag).
 *
 * Usage: wait for window.agSavesReady (a promise that never rejects) before starting Unity.
 */
(function () {
  'use strict';
  var GAMES = {
    'subway-surfers': { old: 'c5a643f20ec51ce05e846e56ab8ee4dc', now: 'dcb1cc8b38ae51c176aed4cce9a35a4a', topUp: true },
    'gang-beasts': { old: 'dd89a4e14ef388698da0eb290141cda9', now: '260ff4fa15e34e5adb88eacecfadf98b' },
    'slime-rancher': { old: '6b9da669c488104785cad059e8434d2d', now: 'e918efbdbb554142a0fd86535b7dff7e' }
  };
  // Subway Surfers: these int32 fields in the save are refilled to these values on every load.
  var TOP_UP = { obfuscatedCoins: 9999999, obfuscatedKeys: 99999 };
  var game = (location.pathname.match(/\/ports\/([^/]+)/) || [])[1];
  var info = GAMES[game];

  function req(r) { return new Promise(function (ok, fail) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { fail(r.error); }; }); }
  function done(tx) { return new Promise(function (ok, fail) { tx.oncomplete = ok; tx.onerror = tx.onabort = function () { fail(tx.error); }; }); }

  async function openDb() {
    if (!window.indexedDB) return null;
    var db = await req(indexedDB.open('/idbfs'));
    if (!db.objectStoreNames.contains('FILE_DATA')) { db.close(); return null; }
    return db;
  }

  async function moveOldSave(db) {
    var flag = 'ag-unity-save-moved:' + game;
    if (localStorage.getItem(flag)) return;
    var oldDir = '/idbfs/' + info.old, newDir = '/idbfs/' + info.now;
    var store = db.transaction('FILE_DATA').objectStore('FILE_DATA');
    var keys = (await req(store.getAllKeys())).map(String);
    var oldKeys = keys.filter(function (k) { return k === oldDir || k.indexOf(oldDir + '/') === 0; });
    if (oldKeys.length) {
      var values = [];
      var read = db.transaction('FILE_DATA').objectStore('FILE_DATA');
      for (var i = 0; i < oldKeys.length; i++) values.push(await req(read.get(oldKeys[i])));
      var tx = db.transaction('FILE_DATA', 'readwrite'), out = tx.objectStore('FILE_DATA');
      oldKeys.forEach(function (k, i) { out.put(values[i], newDir + k.slice(oldDir.length)); });
      await done(tx);
    }
    localStorage.setItem(flag, String(Date.now()));
  }

  function findInt32(bytes, name) {
    var pat = new TextEncoder().encode('\x10' + name + '\x00');
    outer: for (var i = 28; i <= bytes.length - pat.length - 4; i++) {
      for (var j = 0; j < pat.length; j++) if (bytes[i + j] !== pat[j]) continue outer;
      return i + pat.length;
    }
    return -1;
  }

  // Returns 'none' when the game has not made a save yet, otherwise 'ok'.
  async function topUp(db) {
    var dir = '/idbfs/' + info.now + '/Save/';
    var files = ['cloud', 'cloud_old'], found = false;
    for (var f = 0; f < files.length; f++) {
      var key = dir + files[f];
      var entry = await req(db.transaction('FILE_DATA').objectStore('FILE_DATA').get(key));
      if (!entry || !entry.contents) continue;
      found = true;
      var bytes = new Uint8Array(entry.contents);
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length < 28 || view.getInt32(0, true) !== 20 || view.getInt32(24, true) !== bytes.length - 28) continue;
      var changed = false;
      for (var name in TOP_UP) {
        var at = findInt32(bytes, name);
        if (at < 0 || view.getInt32(at, true) >= TOP_UP[name]) continue;
        view.setInt32(at, TOP_UP[name], true);
        changed = true;
      }
      if (!changed) continue;
      bytes.set(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes.slice(28))), 4);
      entry.contents = bytes;
      entry.timestamp = new Date();
      var tx = db.transaction('FILE_DATA', 'readwrite');
      tx.objectStore('FILE_DATA').put(entry, key);
      await done(tx);
    }
    return found ? 'ok' : 'none';
  }

  // First visit: the game only writes its save after it starts, so wait for it, top it up
  // and reload once so the game reads the topped-up save.
  function refillAfterFirstSave() {
    var flag = 'ag-first-save-reload:' + game;
    if (sessionStorage.getItem(flag)) return;
    var tries = 0;
    var timer = setInterval(async function () {
      if (++tries > 60) { clearInterval(timer); return; }
      var db;
      try {
        db = await openDb();
        if (!db) return;
        if (await topUp(db) === 'ok') {
          clearInterval(timer);
          sessionStorage.setItem(flag, '1');
          db.close(); db = null;
          location.reload();
        }
      } catch (e) { /* try again next tick */ }
      finally { if (db) db.close(); }
    }, 5000);
  }

  window.agSavesReady = (async function () {
    if (!info) return;
    var db = await openDb();
    if (!db && info.topUp) { refillAfterFirstSave(); return; }
    if (!db) return;
    var state = 'ok';
    try {
      await moveOldSave(db);
      if (info.topUp) state = await topUp(db);
    } finally { db.close(); }
    if (state === 'none') refillAfterFirstSave();
  })().catch(function (e) { console.warn('AG Arcade save helper:', e); });
})();
