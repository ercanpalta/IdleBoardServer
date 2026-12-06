const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const cfg = require('../src/config');
const auth = require('../src/services/auth');
const state = require('../src/state');
const albumService = require('../src/services/album');
const playlist = require('../src/services/playlist');
const mediaRouter = require('../src/routes/media');

test('Toplu Medya Silme API: Tek istekte dosyaları, önizlemeleri, galeri seçimlerini ve albüm kayıtlarını temizler', async (t) => {
    const app = express();
    app.use(express.json());
    app.use(mediaRouter);
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const token = auth.registerToken();
    const headers = { 'Content-Type': 'application/json', 'x-admin-token': token };

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const tmpA = `bulk-test-a-${suffix}.jpg`;
    const tmpB = `bulk-test-b-${suffix}.jpg`;
    const tmpKeep = `bulk-test-keep-${suffix}.jpg`;
    const missing = `bulk-test-missing-${suffix}.jpg`;

    const pathsToCleanup = [
        path.join(cfg.IMAGES_DIR, tmpA),
        path.join(cfg.IMAGES_DIR, tmpB),
        path.join(cfg.IMAGES_DIR, tmpKeep),
        path.join(cfg.THUMBNAILS_DIR, tmpA),
        path.join(cfg.THUMBNAILS_DIR, tmpB)
    ];

    const backupAlbums = [...albumService.loadAlbums()];
    const backupSelection = new Set(state.selectedImageFiles);
    const backupLastBroadcast = { ...state.lastBroadcast };
    const backupActivityLen = state.activityLog.length;

    // Geçici görseller ve küçük resimler oluştur
    fs.writeFileSync(path.join(cfg.IMAGES_DIR, tmpA), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(cfg.IMAGES_DIR, tmpB), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(cfg.IMAGES_DIR, tmpKeep), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(cfg.THUMBNAILS_DIR, tmpA), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(cfg.THUMBNAILS_DIR, tmpB), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));

    albumService.saveAlbums([]);
    playlist.saveSelectedImages([tmpA, tmpKeep]);
    const alb = albumService.createAlbum({
        name: 'Toplu Silme Test Albümü',
        mediaFiles: [tmpB, tmpKeep],
        selectedMediaFiles: [tmpB, tmpKeep],
        isActive: true,
        schedule: { mode: 'all', dailyCount: 1, rotationOrder: 'sequential' }
    });

    t.after(() => {
        auth.activeTokens.delete(token);
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
        srv.close();
        for (const p of pathsToCleanup) {
            try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
        }
        albumService.saveAlbums(backupAlbums);
        playlist.saveSelectedImages([...backupSelection]);
        state.lastBroadcast = backupLastBroadcast;
        if (state.slideshowTimer) {
            clearTimeout(state.slideshowTimer);
            state.slideshowTimer = null;
        }
    });

    // 1. Geçersiz / boş / dizin geçişli istekler 400 dönmeli
    const resEmpty = await fetch(`${baseUrl}/api/images/bulk-delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fileNames: [] })
    });
    assert.strictEqual(resEmpty.status, 400);

    const resTraversal = await fetch(`${baseUrl}/api/images/bulk-delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fileNames: ['../server.js'] })
    });
    assert.strictEqual(resTraversal.status, 400);

    // 2. Tek istekte tmpA, tmpB ve olmayan missing gönderilir
    const resBulk = await fetch(`${baseUrl}/api/images/bulk-delete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fileNames: [tmpA, tmpB, missing] })
    });
    assert.strictEqual(resBulk.status, 200);
    const body = await resBulk.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.deletedCount, 2);
    assert.deepStrictEqual(body.deleted.sort(), [tmpA, tmpB].sort());
    assert.strictEqual(body.failed.length, 1);
    assert.strictEqual(body.failed[0].fileName, missing);

    // Diskten silinmiş, tmpKeep korunmuş olmalı
    assert.strictEqual(fs.existsSync(path.join(cfg.IMAGES_DIR, tmpA)), false);
    assert.strictEqual(fs.existsSync(path.join(cfg.IMAGES_DIR, tmpB)), false);
    assert.strictEqual(fs.existsSync(path.join(cfg.THUMBNAILS_DIR, tmpA)), false);
    assert.strictEqual(fs.existsSync(path.join(cfg.THUMBNAILS_DIR, tmpB)), false);
    assert.strictEqual(fs.existsSync(path.join(cfg.IMAGES_DIR, tmpKeep)), true);

    // Galeri seçiminden ve albümden temizlenmiş olmalı
    assert.strictEqual(state.selectedImageFiles.has(tmpA), false);
    assert.strictEqual(state.selectedImageFiles.has(tmpKeep), true);
    const refreshedAlbum = albumService.getAlbum(alb.id);
    assert.deepStrictEqual(refreshedAlbum.mediaFiles, [tmpKeep]);
    assert.deepStrictEqual(refreshedAlbum.selectedMediaFiles, [tmpKeep]);

    // Aktivite günlüğüne tek bir "Toplu görsel silindi" kaydı düşmüş olmalı
    assert.ok(state.activityLog.length >= backupActivityLen + 1);
    assert.strictEqual(state.activityLog[0].title, 'Toplu görsel silindi');
    assert.strictEqual(state.activityLog[0].detail, '2 medya silindi');
});
