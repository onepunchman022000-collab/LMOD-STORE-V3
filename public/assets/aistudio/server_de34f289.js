require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const path = require('path');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

const OWNER_EMAIL = process.env.OWNER_EMAIL;
const OWNER_PASS  = process.env.OWNER_PASS;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASS  = process.env.ADMIN_PASS;

const NODE_ENV = process.env.NODE_ENV || 'production';
const PORT = process.env.PORT || 3000;

if (!process.env.MONGODB_URI) { console.error('FATAL: MONGODB_URI missing'); process.exit(1); }
const MONGODB_URI = process.env.MONGODB_URI;

if (!process.env.JWT_SECRET) { console.error('FATAL: JWT_SECRET missing'); process.exit(1); }
const JWT_SECRET = process.env.JWT_SECRET;

if (!OWNER_EMAIL || !OWNER_PASS || !ADMIN_EMAIL || !ADMIN_PASS) {
    console.error('FATAL: OWNER_* or ADMIN_* credentials missing.');
    process.exit(1);
}

let db, modsColl, usersColl, statsColl, settingsColl;

function disabledHtmlPage(title, message) {
    return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${title}</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
<style>body{background:#0d0f17;color:#fff;font-family:'Segoe UI',sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;text-align:center;padding:20px;}
.box{max-width:420px;}i.icon{font-size:60px;color:#ef4444;margin-bottom:20px;}h1{font-size:24px;margin-bottom:10px;}p{color:#8b92a5;font-size:14px;line-height:1.5;}</style>
</head><body><div class="box"><i class="fas fa-shield-alt icon"></i><h1>${title}</h1><p>${message}</p></div></body></html>`;
}

// =========================================================================
// === ADMIN PANEL GUARD (blocks /adminlayloch.html when disabled) =========
// =========================================================================
async function serveAdmin(req, res) {
    try {
        // No-cache to prevent stale admin panel from serving
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        if (!settingsColl) {
            return res.status(503).send('Server starting. Please refresh.');
        }

        const settings = await settingsColl.findOne({ _id: 'global' });

        if (settings && settings.adminPanelEnabled === false) {
            let isOwner = false;
            try {
                const u = jwt.verify(req.cookies.auth, JWT_SECRET);
                if (u.role === 'owner') isOwner = true;
            } catch {}
            if (!isOwner) {
                return res.status(403).send(disabledHtmlPage(
                    'Admin Panel Disabled',
                    'The admin panel has been temporarily disabled by the Owner. Please try again later.'
                ));
            }
        }

        const filePath = path.join(__dirname, 'public', 'adminlayloch.html');
        res.sendFile(filePath, (err) => {
            if (err) {
                console.error('sendFile error:', err);
                if (!res.headersSent) res.status(404).send('Admin panel file not found. Please deploy adminlayloch.html.');
            }
        });
    } catch (e) {
        console.error('serveAdmin error:', e);
        res.status(500).send('Server error');
    }
}

// Admin panel routes — MUST be before static middleware
app.get('/adminlayloch.html', serveAdmin);
// Backwards compat
app.get('/admin', serveAdmin);
app.get('/admin.html', serveAdmin);

app.use(express.static(path.join(__dirname, 'public')));

// =========================================================================
// === BLOCK CHECK MIDDLEWARE FOR USERS ====================================
// =========================================================================
const globalLimiter = rateLimit({ windowMs: 60 * 1000, max: 300, message: { error: 'Too many requests' } });
app.use('/api', globalLimiter);

app.use('/api', async (req, res, next) => {
    if (!usersColl) return next();

    // Admin/Owner bypass
    if (req.cookies && req.cookies.auth) {
        try {
            const u = jwt.verify(req.cookies.auth, JWT_SECRET);
            if (u.role === 'admin' || u.role === 'owner') return next();
        } catch {}
    }

    const exempt = ['/login', '/logout', '/verify', '/settings'];
    if (exempt.some(p => req.path === p || req.path.startsWith(p + '/'))) return next();

    try {
        const ut = req.cookies && req.cookies.user_token;
        if (ut) {
            const decoded = jwt.verify(ut, JWT_SECRET);
            if (decoded && decoded.id) {
                const userId = typeof decoded.id === 'number' ? decoded.id : Number(decoded.id);
                const user = await usersColl.findOne({ _id: userId });
                if (user && user.isBlocked) {
                    return res.status(403).json({
                        ok: false,
                        blocked: true,
                        error: 'This device has been blocked by Owner.'
                    });
                }
            }
        }
    } catch (e) {}
    next();
});
// === END BLOCK MIDDLEWARE ================================================

async function connectDB() {
    try {
        const client = new MongoClient(MONGODB_URI);
        await client.connect();
        db = client.db('gm_mod');
        modsColl = db.collection('mods');
        usersColl = db.collection('users');
        statsColl = db.collection('stats');
        settingsColl = db.collection('settings');

        const setExists = await settingsColl.findOne({ _id: 'global' });
if (!setExists) {
    await settingsColl.insertOne({
        _id: 'global', maintenance: false, downloadsEnabled: true, adminPanelEnabled: true,
        registrationOpen: true, announcement: "",
        logoText: "LMOD-FREE",
        heroTitle: "Download The Best Game Mods Instantly",
        heroSubtitle: "Discover, download, and manage thousands of high-quality mods for your favorite games.",
        safePromise: "Every mod on LMOD-FREE is made or reviewed by Loch's team before it goes online. They are safe to use: no virus, no malware, no spyware, and nothing that steals your data. Our mods never ask for your passwords, your bank details or any payment.",
        safeRules: "Download only from this website or our official Telegram channels.\nNever type your game, Google or Telegram password into a mod menu.\nDon't download \"the same mod\" from random links or videos.\nUse mods in online games at your own risk. A game can ban accounts.",
        loaderTitle: "Welcome to LMOD-FREE",
        loaderSubtitle: "Your premium destination for game mods",
        loaderImage: "https://cdn-icons-png.flaticon.com/512/2666/2666505.png",
        categories: [
            { id: "action", name: "Action", icon: "fa-bolt" },
            { id: "horror", name: "Horror", icon: "fa-skull" },
            { id: "adventure", name: "Adventure", icon: "fa-compass" }
        ],
        communityLinks: [
            { id: "1", name: "Mods Channel", url: "https://t.me/ChiefMods", icon: "fa-telegram", color: "#229ED9", image: "" },
            { id: "2", name: "Community Chat", url: "https://wa.me/123456789", icon: "fa-whatsapp", color: "#25D366", image: "" }
        ]
    });
} else {
    // Migration for existing installs
    if (setExists.logoText === undefined || setExists.logoText === 'GM-MOD') await settingsColl.updateOne({ _id: 'global' }, { $set: { logoText: "LMOD-FREE" } });
    if (setExists.loaderTitle === undefined || setExists.loaderTitle === 'Welcome to GM-MOD') await settingsColl.updateOne({ _id: 'global' }, { $set: { loaderTitle: "Welcome to LMOD-FREE" } });
    if (setExists.safePromise && setExists.safePromise.includes('GM-MOD')) {
        await settingsColl.updateOne({ _id: 'global' }, { $set: { safePromise: setExists.safePromise.replace(/GM-MOD/g, 'LMOD-FREE') } });
    }
    if (setExists.loaderSubtitle === undefined) await settingsColl.updateOne({ _id: 'global' }, { $set: { loaderSubtitle: "Your premium destination for game mods" } });
    if (setExists.loaderImage === undefined) await settingsColl.updateOne({ _id: 'global' }, { $set: { loaderImage: "https://cdn-icons-png.flaticon.com/512/2666/2666505.png" } });
    if (setExists.communityLinks === undefined) await settingsColl.updateOne({ _id: 'global' }, { $set: { communityLinks: [] } });
    if (setExists.adminPanelEnabled === undefined) await settingsColl.updateOne({ _id: 'global' }, { $set: { adminPanelEnabled: true } });
    // NEW: Default safeRules migration
    if (setExists.safeRules === undefined) await settingsColl.updateOne({ _id: 'global' }, { $set: { safeRules: "Download only from this website or our official Telegram channels.\nNever type your game, Google or Telegram password into a mod menu.\nDon't download \"the same mod\" from random links or videos.\nUse mods in online games at your own risk. A game can ban accounts." } });
}

        const statsExists = await statsColl.findOne({ _id: 'global' });
        if (!statsExists) {
            await statsColl.insertOne({ _id: 'global', visits: 0, global_downloads: 0, global_loves: 0, global_ratings: 0 });
        }

        console.log("MongoDB Connected Successfully");
        app.listen(PORT, () => console.log(`LAYLOCH Server running on port ${PORT}`));
    } catch (err) {
        console.error("MongoDB Connection Error:", err);
        process.exit(1);
    }
}
connectDB();

async function requireAuth(req, res, next) {
    let user;
    try { user = jwt.verify(req.cookies.auth, JWT_SECRET); }
    catch { return res.status(401).json({ error: 'Unauthorized' }); }
    req.user = user;
    if (user.role === 'admin') {
        try {
            if (settingsColl) {
                const settings = await settingsColl.findOne({ _id: 'global' });
                if (settings && settings.adminPanelEnabled === false) {
                    return res.status(403).json({ error: 'Admin panel is disabled by Owner.' });
                }
            }
        } catch (e) { return res.status(500).json({ error: 'Server error' }); }
    }
    next();
}

function getCookieOptions(req, extra = {}) {
    const isHttps = req && (req.secure || req.headers['x-forwarded-proto'] === 'https');
    return { httpOnly: true, secure: isHttps ? true : false, sameSite: 'lax', path: '/', ...extra };
}

function isSafeUrl(url, allowDataImage = false) {
    if (!url) return false;
    if (allowDataImage && url.startsWith('data:image/')) return true;
    try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
const pollLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { ok: false } });
const deviceLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });

app.get('/api/settings', async (req, res) => {
    try { res.json(await settingsColl.findOne({ _id: 'global' })); }
    catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/settings', requireAuth, async (req, res) => {
    try {
        const { _id, ...updates } = req.body;
        await settingsColl.updateOne({ _id: 'global' }, { $set: updates });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/auth-device', deviceLimiter, async (req, res) => {
    try {
        const { deviceId, country, device, version, fingerprint } = req.body;
        if (!deviceId) return res.status(400).json({ error: 'Device ID required' });

        const blockClauses = [{ deviceId }];
        if (fingerprint && fingerprint !== 'unknown') blockClauses.push({ fingerprint });
        const blockedMatch = await usersColl.findOne({ isBlocked: true, $or: blockClauses });
        if (blockedMatch) {
            return res.status(403).json({ ok: false, blocked: true, error: 'This device has been blocked by Owner.' });
        }

        const matchClauses = [{ deviceId }];
        if (fingerprint && fingerprint !== 'unknown') matchClauses.push({ fingerprint });
        let user = await usersColl.findOne({ $or: matchClauses });

        if (user) {
            if (user.isBlocked) {
                return res.status(403).json({ ok: false, blocked: true, error: 'This device has been blocked by Owner.' });
            }
            await usersColl.updateOne({ _id: user._id }, { $set: { last_seen: Date.now(), ip_country: country, deviceId, fingerprint } });
        } else {
            user = {
                _id: Date.now() + Math.floor(Math.random() * 1000),
                deviceId, fingerprint: fingerprint || 'unknown',
                name: `Guest-${deviceId.slice(0, 5)}`,
                country: country || 'UN',
                device: device || 'Unknown Device',
                version: version || 'Unknown OS',
                last_seen: Date.now(), isBlocked: false
            };
            await usersColl.insertOne(user);
        }

        const token = jwt.sign({ id: user._id, deviceId: user.deviceId }, JWT_SECRET, { expiresIn: '10y' });
        res.cookie('user_token', token, getCookieOptions(req, { maxAge: 315360000000 }));
        res.json({ ok: true, user: { id: user._id, name: user.name, device: user.device } });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/user-verify', pollLimiter, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.status(400).json({ ok: false });
        const user = await usersColl.findOne({ _id: Number(id) });
        if (!user || user.isBlocked) return res.json({ ok: false, blocked: user ? true : false });
        await usersColl.updateOne({ _id: Number(id) }, { $set: { last_seen: Date.now() } });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false }); }
});

app.post('/api/user-offline', async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.json({ ok: false });
        await usersColl.updateOne({ _id: Number(id) }, { $set: { last_seen: 0 } });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false }); }
});

app.get('/api/users', requireAuth, async (req, res) => {
    try {
        const users = await usersColl.find().toArray();
        res.json(users.map(u => ({ ...u, id: u._id, online: u.last_seen && (Date.now() - u.last_seen < 30000) })));
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/users/:id', requireAuth, async (req, res) => {
    try { await usersColl.deleteOne({ _id: Number(req.params.id) }); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/users/:id/block', requireAuth, async (req, res) => {
    try {
        const user = await usersColl.findOne({ _id: Number(req.params.id) });
        if (!user) return res.status(404).json({ error: 'User not found' });
        await usersColl.updateOne({ _id: Number(req.params.id) }, { $set: { isBlocked: !user.isBlocked } });
        res.json({ ok: true, isBlocked: !user.isBlocked });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/login', loginLimiter, async (req, res) => {
    try {
        const { email, password, type } = req.body || {};
        let role = null;
        if (type === 'owner') {
            if (email === OWNER_EMAIL && password === OWNER_PASS) role = 'owner';
        } else {
            if (settingsColl) {
                const settings = await settingsColl.findOne({ _id: 'global' });
                if (settings && settings.adminPanelEnabled === false) {
                    return res.status(403).json({ error: 'Admin panel has been disabled by Owner.' });
                }
            }
            if (email === ADMIN_EMAIL && password === ADMIN_PASS) role = 'admin';
        }
        if (!role) return res.status(401).json({ error: 'Invalid credentials' });
        const token = jwt.sign({ role }, JWT_SECRET, { expiresIn: '10y' });
        res.cookie('auth', token, getCookieOptions(req, { maxAge: 315360000000 }));
        res.json({ ok: true, role });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.get('/api/verify', requireAuth, (req, res) => {
    const requestedRole = req.query.role;
    if (requestedRole && req.user.role !== requestedRole) {
        if (req.user.role === 'owner' && requestedRole === 'admin') return res.json({ ok: true, role: 'owner', elevated: true });
        return res.status(403).json({ error: 'Unauthorized Role' });
    }
    res.json({ ok: true, role: req.user.role });
});

app.post('/api/logout', (req, res) => {
    res.clearCookie('auth', getCookieOptions(req));
    res.clearCookie('user_token', getCookieOptions(req));
    res.json({ ok: true });
});

app.post('/api/stats/visit', async (req, res) => {
    try { await statsColl.updateOne({ _id: 'global' }, { $inc: { visits: 1 } }); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/stats/action/:type/:id', async (req, res) => {
    try {
        const settings = await settingsColl.findOne({ _id: 'global' });
        if (req.params.type === 'download' && !settings.downloadsEnabled) return res.status(403).json({ error: 'Downloads are disabled.' });
        const { type, id } = req.params;
        const modId = Number(id);
        const clientIp = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
        if (type === 'download') {
            const downloadKey = `${clientIp}_mod_${modId}`;
            const alreadyDownloaded = await statsColl.findOne({ _id: downloadKey });
            if (!alreadyDownloaded) {
                await statsColl.insertOne({ _id: downloadKey, timestamp: Date.now() });
                await statsColl.updateOne({ _id: 'global' }, { $inc: { global_downloads: 1 } });
                await modsColl.updateOne({ _id: modId }, { $inc: { downloads: 1 } });
                const mod = await modsColl.findOne({ _id: modId });
                return res.json({ ok: true, counted: true, newCount: mod ? mod.downloads : 1 });
            }
            return res.json({ ok: true, counted: false });
        }
        if (type === 'love') {
            await modsColl.updateOne({ _id: modId }, { $inc: { loves: 1 } });
            await statsColl.updateOne({ _id: 'global' }, { $inc: { global_loves: 1 } });
        } else if (type === 'rating') {
            await modsColl.updateOne({ _id: modId }, { $inc: { ratings: 1 } });
            await statsColl.updateOne({ _id: 'global' }, { $inc: { global_ratings: 1 } });
        }
        const updatedMod = await modsColl.findOne({ _id: modId });
        res.json({ ok: true, newCount: type === 'love' ? (updatedMod?.loves || 1) : (updatedMod?.ratings || 1) });
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/stats/reset/all', requireAuth, async (req, res) => {
    try {
        await modsColl.deleteMany({});
        await statsColl.deleteMany({ _id: { $ne: 'global' } });
        await statsColl.updateOne({ _id: 'global' }, { $set: { visits: 0, global_downloads: 0, global_loves: 0, global_ratings: 0 } });
        res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: 'Failed to reset' }); }
});

app.post('/api/stats/reset/:field', requireAuth, async (req, res) => {
    const { field } = req.params;
    const allowedFields = ['visits', 'global_downloads', 'global_loves_ratings', 'mods', 'visits_minus_one'];
    if (!allowedFields.includes(field)) return res.status(400).json({ error: 'Invalid field' });
    try {
        if (field === 'visits') {
            await statsColl.updateOne({ _id: 'global' }, { $set: { visits: 0 } });
        } else if (field === 'visits_minus_one') {
            const current = await statsColl.findOne({ _id: 'global' });
            const newVal = Math.max(0, (current?.visits || 0) - 1);
            await statsColl.updateOne({ _id: 'global' }, { $set: { visits: newVal } });
        } else if (field === 'global_downloads') {
            await statsColl.updateOne({ _id: 'global' }, { $set: { global_downloads: 0 } });
            await modsColl.updateMany({}, { $set: { downloads: 0 } });
        } else if (field === 'global_loves_ratings') {
            await statsColl.updateOne({ _id: 'global' }, { $set: { global_loves: 0, global_ratings: 0 } });
            await modsColl.updateMany({}, { $set: { loves: 0, ratings: 0 } });
        } else if (field === 'mods') {
            await modsColl.deleteMany({});
        }
        res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: 'Failed to reset field' }); }
});

app.get('/api/stats', async (req, res) => {
    try {
        const globalStats = await statsColl.findOne({ _id: 'global' });
        const mods = await modsColl.find().toArray();
        const userCount = await usersColl.countDocuments();
        let statsData = {
            visits: globalStats?.visits || 0,
            global_downloads: globalStats?.global_downloads || 0,
            global_loves: globalStats?.global_loves || 0,
            global_ratings: globalStats?.global_ratings || 0,
            total_users: userCount, mods: {}
        };
        mods.forEach(m => { statsData.mods[m._id] = { downloads: m.downloads || 0, loves: m.loves || 0, ratings: m.ratings || 0 }; });
        res.json(statsData);
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.get('/api/mods', async (req, res) => {
    try {
        const mods = await modsColl.find().sort({ _id: -1 }).toArray();
        res.json(mods.map(m => ({ ...m, id: m._id })));
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/mods', requireAuth, async (req, res) => {
    try {
        const mod = req.body;
        if (!mod || !mod.title || !mod.game || !mod.desc || !mod.downloadUrl) return res.status(400).json({ error: 'Missing fields' });
        if (!isSafeUrl(mod.downloadUrl)) return res.status(400).json({ error: 'Invalid download URL (Must be https)' });
        if (mod.youtubeUrl && !isSafeUrl(mod.youtubeUrl)) return res.status(400).json({ error: 'Invalid YouTube URL (Must be https)' });
        if (Array.isArray(mod.images)) {
            for (const img of mod.images) {
                if (!isSafeUrl(img, true)) return res.status(400).json({ error: 'Invalid image URL' });
            }
        }
        if (mod.img && !isSafeUrl(mod.img, true)) return res.status(400).json({ error: 'Invalid cover image' });
        if (mod.id) {
            await modsColl.updateOne({ _id: Number(mod.id) }, { $set: { ...mod, _id: Number(mod.id) } });
            res.json({ ok: true, id: mod.id });
        } else {
            const newId = Date.now();
            await modsColl.insertOne({ ...mod, _id: newId, downloads: 0, loves: 0, ratings: 0, badge: mod.badge || 'NEW' });
            res.json({ ok: true, id: newId });
        }
    } catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/mods/:id', requireAuth, async (req, res) => {
    try { await modsColl.deleteOne({ _id: Number(req.params.id) }); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: 'Failed' }); }
});

app.get('/owner', (req, res) => res.sendFile(path.join(__dirname, 'public', 'owner.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
