import { openDB } from 'idb';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import manifest from './turbo-files.json';

const chunkSize = 8 * 1024 * 1024;
const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);

export async function openWeights(report: (message: string) => void) {
    const db = await openDB('sparkles-sd-turbo', 1, {
        upgrade(database) { database.createObjectStore('weights'); },
    });
    const store = 'weights';
    let completed = 0;
    try {
        const available = await navigator.storage.estimate();
        let missing = 0;
        for (const file of manifest.files) {
            if (!await db.get(store, file.sha256)) missing += file.bytes;
        }
        if (missing && available.quota && available.quota - (available.usage ?? 0) < missing * 1.05) {
            throw new Error('Insufficient browser storage for SD-Turbo');
        }
    } catch (error) {
        db.close();
        throw error;
    }

    async function read(path: string) {
        const file = manifest.files.find(item => item.path === path);
        if (!file) throw new Error('Unknown model file');
        const key = file.sha256;
        const data = new Uint8Array(file.bytes);
        const progress = (label: string, bytes: number) =>
            report(label + ' SD-Turbo · ' + Math.floor(100 * (completed + bytes) / total) + '%');

        if (await db.get(store, key)) {
            let offset = 0;
            while (offset < data.length) {
                const chunk = await db.get(store, [key, offset]);
                if (!(chunk instanceof Uint8Array) || chunk.length !== Math.min(chunkSize, data.length - offset)) break;
                data.set(chunk, offset);
                offset += chunk.length;
                progress('Restoring', offset);
            }
            if (offset === data.length && bytesToHex(sha256(data)) === key) {
                completed += data.length;
                return data;
            }
            await db.delete(store, key);
        }

        const response = await fetch(manifest.base + path, { cache: 'no-store' });
        if (!response.ok || !response.body) throw new Error('Model download failed · HTTP ' + response.status);
        const reader = response.body.getReader();
        let offset = 0;
        let percent = -1;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            data.set(value, offset);
            offset += value.length;
            const next = Math.floor(offset * 100 / data.length);
            if (next !== percent) progress('Downloading', offset);
            percent = next;
        }
        if (offset !== file.bytes || bytesToHex(sha256(data)) !== key) throw new Error('Model integrity check failed');
        // Store modest records and mark the file complete only after every write commits.
        for (let start = 0; start < data.length; start += chunkSize) {
            await db.put(store, data.slice(start, start + chunkSize), [key, start]);
        }
        await db.put(store, true, key);
        completed += data.length;
        return data;
    }
    return { read, close: () => db.close() };
}
