import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ZipWriter, readZip, crc32 } from '../js/zip.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('files come back byte for byte', async () => {
  const photo = randomBytes(300000);
  const zip = new ZipWriter();
  zip.add('fitness-data.json', new TextEncoder().encode('{"a":1}').buffer);
  zip.add('photos/2027-01-01.jpg', new Uint8Array(photo).buffer);
  const files = await readZip(zip.finish());
  assert.deepEqual([...files.keys()], ['fitness-data.json', 'photos/2027-01-01.jpg']);
  assert.ok(Buffer.from(await files.get('photos/2027-01-01.jpg')()).equals(photo));
});

test('damaged and foreign files are refused', async () => {
  const zip = new ZipWriter();
  zip.add('a.txt', new TextEncoder().encode('hello').buffer);
  const bytes = new Uint8Array(await zip.finish().arrayBuffer());
  bytes[36] ^= 1;
  await assert.rejects((await readZip(new Blob([bytes]))).get('a.txt')(), /damaged/);
  await assert.rejects(readZip(new Blob(['not a zip'])), /not a backup/);
});
