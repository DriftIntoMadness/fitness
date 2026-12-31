// Everything lives in IndexedDB on the phone. Nothing is sent anywhere.
// Photo files are stored byte for byte as they were picked. A small thumbnail
// is kept next to each one so the history list does not load full photos.

let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('fitness', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('settings');
      db.createObjectStore('days', { keyPath: 'date' });
      db.createObjectStore('photos', { keyPath: 'date' });
      db.createObjectStore('thumbs', { keyPath: 'date' });
    };
    request.onsuccess = () => {
      const db = request.result;
      const reset = () => {
        opening = undefined;
      };
      db.onversionchange = () => {
        db.close();
        reset();
      };
      db.onclose = reset; // iOS can drop the connection in the background
      resolve(db);
    };
    request.onerror = () => {
      opening = undefined;
      reject(request.error);
    };
  });
  return opening;
}

async function transact(stores, mode, work) {
  const run = async () => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const result = work(...stores.map((name) => tx.objectStore(name)));
      tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : undefined);
      tx.onabort = () => reject(tx.error || new Error('Saving was interrupted'));
    });
  };
  try {
    return await run();
  } catch (error) {
    // iOS can lose the connection while the app is in the background.
    if (!['InvalidStateError', 'UnknownError'].includes(error.name)) throw error;
    opening = undefined;
    return run();
  }
}

export const getSettings = () => transact(['settings'], 'readonly', (s) => s.get('main'));
export const getDays = () => transact(['days'], 'readonly', (s) => s.getAll());
export const getPhoto = (date) => transact(['photos'], 'readonly', (s) => s.get(date));
export const hasPhoto = async (date) => (await transact(['photos'], 'readonly', (s) => s.count(date))) > 0;
export const getThumb = (date) => transact(['thumbs'], 'readonly', (s) => s.get(date));

export const saveSettings = (settings) =>
  transact(['settings'], 'readwrite', (s) => void s.put(settings, 'main'));

export const saveSettingsAndDay = (settings, day) =>
  transact(['settings', 'days'], 'readwrite', (s, d) => {
    s.put(settings, 'main');
    if (day) d.put(day);
  });

export const saveDay = (day) => transact(['days'], 'readwrite', (d) => void d.put(day));

export const savePhoto = (day, photo, thumb) =>
  transact(['days', 'photos', 'thumbs'], 'readwrite', (d, p, t) => {
    d.put(day);
    p.put({ date: day.date, ...photo });
    if (thumb) t.put({ date: day.date, bytes: thumb });
    else t.delete(day.date);
  });

export const removePhoto = (day) =>
  transact(['days', 'photos', 'thumbs'], 'readwrite', (d, p, t) => {
    d.put(day);
    p.delete(day.date);
    t.delete(day.date);
  });

export const putPhotoOnly = (photo, thumb) =>
  transact(['photos', 'thumbs'], 'readwrite', (p, t) => {
    p.put(photo);
    if (thumb) t.put({ date: photo.date, bytes: thumb });
    else t.delete(photo.date);
  });

// Swaps in restored data in one go, dropping photos that no day points to.
export const replaceAll = (settings, days) =>
  transact(['settings', 'days', 'photos', 'thumbs'], 'readwrite', (s, d, p, t) => {
    s.put(settings, 'main');
    d.clear();
    const keep = new Set();
    for (const day of days) {
      d.put(day);
      if (day.photo) keep.add(day.date);
    }
    for (const store of [p, t]) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => keys.result.filter((key) => !keep.has(key)).forEach((key) => store.delete(key));
    }
  });
