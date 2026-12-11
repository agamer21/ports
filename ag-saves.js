/* AG Arcade save helper for the Unity ports.
 *
 * 1. Unity names its IndexedDB save folder /idbfs/<md5 of the game's address>. These games moved
 *    from /assets/arcade/ports/<game> to /ports/<game> on 2026-12-11, so an existing save is
 *    copied to the new folder once (the old copy is kept).
 * 2. Subway Surfers: coins are topped up to MAX_COINS on every load ("infinite" coins).
 *    The save is [int32 20][SHA-1 of BSON][int32 BSON length][BSON]; the checksum is recomputed.
 *
 * Usage: wait for window.agSavesReady (a promise that never rejects) before starting Unity.
 */
(function () {
  'use strict';
  var GAMES = {
    'subway-surfers': { old: 'c5a643f20ec51ce05e846e56ab8ee4dc', now: 'dcb1cc8b38ae51c176aed4cce9a35a4a', coins: true },
    'gang-beasts': { old: 'dd89a4e14ef388698da0eb290141cda9', now: '260ff4fa15e34e5adb88eacecfadf98b' },
    'slime-rancher': { old: '6b9da669c488104785cad059e8434d2d', now: 'e918efbdbb554142a0fd86535b7dff7e' }
  };
  var MAX_COINS = 9999999;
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

  async function topUpCoins(db) {
    var dir = '/idbfs/' + info.now + '/Save/';
    var files = ['cloud', 'cloud_old'];
    for (var f = 0; f < files.length; f++) {
      var key = dir + files[f];
      var entry = await req(db.transaction('FILE_DATA').objectStore('FILE_DATA').get(key));
      if (!entry || !entry.contents) continue;
      var bytes = new Uint8Array(entry.contents);
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length < 28 || view.getInt32(0, true) !== 20 || view.getInt32(24, true) !== bytes.length - 28) continue;
      var at = findInt32(bytes, 'obfuscatedCoins');
      if (at < 0 || view.getInt32(at, true) >= MAX_COINS) continue;
      view.setInt32(at, MAX_COINS, true);
      bytes.set(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes.slice(28))), 4);
      entry.contents = bytes;
      entry.timestamp = new Date();
      var tx = db.transaction('FILE_DATA', 'readwrite');
      tx.objectStore('FILE_DATA').put(entry, key);
      await done(tx);
    }
  }

  window.agSavesReady = (async function () {
    if (!info) return;
    var db = await openDb();
    if (!db) return;
    try {
      await moveOldSave(db);
      if (info.coins) await topUpCoins(db);
    } finally { db.close(); }
  })().catch(function (e) { console.warn('AG Arcade save helper:', e); });
})();
