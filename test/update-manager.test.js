const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const updateManager = require('../updateManager');

const ROOT_DIR = path.resolve(__dirname, '..');

test('UpdateManager: Aynı sürümde ve bağlı ekran yokken güncelleme bildirimi gösterilmez', (t) => {
    t.after(() => {
        updateManager._resetClientVersionForTests();
        updateManager._setUpdateCacheForTests({ server: null, client: null, lastChecked: 0 });
    });

    updateManager._resetClientVersionForTests();
    updateManager._setUpdateCacheForTests({
        server: { tag_name: 'v1.1.0', name: 'v1.1.0', body: '', assets: [] },
        client: { tag_name: 'v1.1.0', name: 'v1.1.0', body: '', assets: [] },
        lastChecked: Date.now()
    });

    const status = updateManager.buildUpdateStatusResponse(ROOT_DIR, () => 0, () => []);
    assert.strictEqual(status.server.hasUpdate, false);
    assert.strictEqual(status.client.hasUpdate, false);
    assert.strictEqual(status.client.currentVersion, null);
});

test('UpdateManager: Bağlı ekran aynı sürümdeyse hasUpdate false, daha eski bir ekran varsa true döner', (t) => {
    t.after(() => {
        updateManager._resetClientVersionForTests();
        updateManager._setUpdateCacheForTests({ server: null, client: null, lastChecked: 0 });
    });

    updateManager._resetClientVersionForTests();
    updateManager._setUpdateCacheForTests({
        server: { tag_name: 'v1.1.0', name: 'v1.1.0', body: '', assets: [] },
        client: { tag_name: 'v1.1.0', name: 'v1.1.0', body: '', assets: [] },
        lastChecked: Date.now()
    });

    // Tüm bağlı ekranlar 1.1.0 -> güncelleme yok
    const clientsUpToDate = [{ isAdmin: false, clientVersion: '1.1.0' }];
    const upToDate = updateManager.buildUpdateStatusResponse(ROOT_DIR, () => 1, () => clientsUpToDate);
    assert.strictEqual(upToDate.client.currentVersion, '1.1.0');
    assert.strictEqual(upToDate.client.hasUpdate, false);

    // Ekranlardan biri 1.0.0 -> güncelleme var
    const clientsMixed = [
        { isAdmin: false, clientVersion: '1.1.0' },
        { isAdmin: false, clientVersion: '1.0.0' }
    ];
    const mixed = updateManager.buildUpdateStatusResponse(ROOT_DIR, () => 2, () => clientsMixed);
    assert.strictEqual(mixed.client.currentVersion, '1.0.0');
    assert.strictEqual(mixed.client.hasUpdate, true);

    // Yeni sunucu sürümü (v1.2.0) -> sunucu güncellemesi var
    updateManager._setUpdateCacheForTests({
        server: { tag_name: 'v1.2.0', name: 'v1.2.0', body: '', assets: [] },
        client: { tag_name: 'v1.1.0', name: 'v1.1.0', body: '', assets: [] },
        lastChecked: Date.now()
    });
    const newerServer = updateManager.buildUpdateStatusResponse(ROOT_DIR, () => 1, () => clientsUpToDate);
    assert.strictEqual(newerServer.server.hasUpdate, true);
    assert.strictEqual(newerServer.client.hasUpdate, false);
});

test('UpdateManager: Windows güncelleme betiği gömülü node.exe, görev zamanlayıcı, timeout, log ve rollback içerir', () => {
    const script = updateManager.buildWindowsServerUpdateScript({
        currentPid: 4321,
        sourceDir: 'C:\\Temp\\upd\\extracted',
        serverDir: 'C:\\Program Files\\IdleBoard Server',
        backupDir: 'C:\\Program Files\\IdleBoard Server\\data\\update-backup',
        tempDir: 'C:\\Temp\\upd',
        nodeExePath: 'C:\\Program Files\\IdleBoard Server\\node.exe',
        targetVersion: '1.2.0'
    });

    assert.ok(script.includes('set "NODE_EXE=C:\\Program Files\\IdleBoard Server\\node.exe"'));
    assert.ok(script.includes('schtasks /query /tn "IdleBoardServer"'));
    assert.ok(script.includes('schtasks /run /tn "IdleBoardServer"'));
    assert.ok(script.includes('start "" /B "%NODE_EXE%" "C:\\Program Files\\IdleBoard Server\\server.js"'));
    assert.ok(!script.includes('start "" node server.js'));
    assert.ok(script.includes('if %waited% geq 60 goto timeout_exit'));
    assert.ok(script.includes('where npm >nul 2>&1'));
    assert.ok(script.includes('robocopy "C:\\Program Files\\IdleBoard Server\\data\\update-backup"'));
    assert.ok(script.includes('update.log'));
});

