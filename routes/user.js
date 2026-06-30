const express = require('express');
const router = express.Router();
const db = require('../db/db');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const validate = require('../middleware/validation');
const schemas = require('../db/validationSchemas');
// Google Client Init
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID_WEB);
const logger = require('../logger'); // Sicherstellen, dass der Pfad stimmt
/* ───────────────────────────────────────────────────────────
 
   🔒 HELPER: Token Hashing (SHA-256)
   Wir speichern NIEMALS den rohen Token in der DB.
   ─────────────────────────────────────────────────────────── */
function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function generateBuddyId() {
    // Generiert 8 zufällige Zeichen (Großbuchstaben und Zahlen)
    // Wir lassen O, 0, I, 1 weg, um Verwechslungen zu vermeiden
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let result = 'SA-'; // Präfix für StayAlive
    for (let i = 0; i < 6; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
        if (i === 2) result += '-'; // Trenner in der Mitte: SA-XXX-XXX
    }
    return result;
}
router.post('/google', validate(schemas.socialLogin), async (req, res) => {
    const { id_token, device_id, fcm_token } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress;
    const userAgent = req.headers['user-agent'] || 'unknown';

    let connection = null;

    try {
        // 1. Google ID-Token verifizieren
        const ticket = await client.verifyIdToken({
            idToken: id_token,
            audience: [
                process.env.GOOGLE_CLIENT_ID_IOS,
                process.env.GOOGLE_CLIENT_ID_WEB
            ],
        });
        const payload = ticket.getPayload();
        const { sub: googleSub, email, given_name: firstName, picture: avatarUrl } = payload;

        connection = await db.getConnection();
        await connection.beginTransaction();

        // 2. Suche nach bestehender Social-Auth Verknüpfung
        const [socialRows] = await connection.query(
            'SELECT user_id FROM user_social_auth WHERE provider = "google" AND provider_id = ?',
            [googleSub]
        );

        let userId;
        let isNewUser = false;
        let finalBuddyId;

        if (socialRows.length > 0) {
            // Bestehender Benutzer
            userId = socialRows[0].user_id;

            const [userStatusCheck] = await connection.query(
                'SELECT status, is_deleted, buddy_id FROM users WHERE id = ?', 
                [userId]
            );

            if (userStatusCheck.length > 0) {
                const userDbStatus = userStatusCheck[0];
                finalBuddyId = userDbStatus.buddy_id;

                // Zugriff verweigern, wenn Konto blockiert ist
                if (userDbStatus.status === 'blocked' && userDbStatus.is_deleted === 0) {
                    await connection.rollback();
                    return res.status(403).json({ 
                        success: false, 
                        error_code: 'ACCOUNT_BANNED'
                    });
                }

                // Reaktivierung bei Soft-Delete oder einfaches Update des FCM-Tokens
                if (userDbStatus.is_deleted === 1) {
                    isNewUser = true; 
                    await connection.query(
                        'UPDATE users SET is_deleted = 0, deleted_at = NULL, status = "active", fcm_token = ? WHERE id = ?',
                        [fcm_token || null, userId]
                    );
                } else {
                    await connection.query(
                        'UPDATE users SET fcm_token = ? WHERE id = ?',
                        [fcm_token || null, userId]
                    );
                }
            }
        } else {
            // Neuregistrierung
            userId = uuidv4();
            finalBuddyId = generateBuddyId();
            isNewUser = true;

            // Stammdaten anlegen
            await connection.query(
                'INSERT INTO users (id, buddy_id, email, first_name, status, accepted_terms_at, fcm_token) VALUES (?, ?, ?, ?, "active", NOW(), ?)',
                [userId, finalBuddyId, email, firstName || 'User', fcm_token || null]
            );

            // Provider-Verknüpfung anlegen
            await connection.query(
                'INSERT INTO user_social_auth (user_id, provider, provider_id) VALUES (?, "google", ?)',
                [userId, googleSub]
            );

            // Initialen Standort-Eintrag erstellen
            await connection.query(
                'INSERT INTO user_locations (user_id, lat, lng) VALUES (?, 0, 0)',
                [userId]
            );
        }

        // 3. Authentifizierungstokens erstellen
        const accessToken = jwt.sign(
            { id: userId, email, role: 'user', jti: crypto.randomUUID() },
            process.env.JWT_ACCESS_SECRET,
            { expiresIn: '15m', issuer: process.env.JWT_ISSUER || 'imsafetoday.com', audience: 'mobile-app' }
        );

        const refreshToken = jwt.sign(
            { id: userId, device_id },
            process.env.JWT_REFRESH_SECRET,
            { expiresIn: '365d', issuer: process.env.JWT_ISSUER || 'imsafetoday.com' }
        );

        // 4. Sitzungsverwaltung (Refresh Token Persistenz)
        await connection.query(
            'DELETE FROM refresh_tokens WHERE user_id = ? AND device_id = ?',
            [userId, device_id]
        );

        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 365);

        await connection.query(
            'INSERT INTO refresh_tokens (user_id, token_hash, device_id, user_agent, ip_address, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            [userId, hashToken(refreshToken), device_id, userAgent, ipAddress, expiresAt]
        );

        await connection.commit();

        res.json({
            success: true,
            is_new_user: isNewUser, 
            accessToken,
            refreshToken,
            user: { 
                id: userId, 
                buddy_id: finalBuddyId,
                email, 
                firstName, 
                avatar: avatarUrl 
            }
        });

    } catch (error) {
        if (connection) await connection.rollback();
        console.error("--- LOGIN_ERROR_STACKTRACE ---");
        console.error(error);
        
        res.status(500).json({ 
            success: false, 
            error_code: 'INTERNAL_ERROR', 
            message: error.message 
        });
    } finally {
        if (connection) connection.release();
    }
});


/* ───────────────────────────────────────────────────────────
   🍏 SECURE APPLE LOGIN
   ─────────────────────────────────────────────────────────── */
   const appleSignin = require('apple-signin-auth');

   router.post('/apple', validate(schemas.socialLogin), async (req, res) => {
       const { identityToken, device_id, fcm_token, first_name } = req.body;
       const ipAddress = req.ip || req.connection.remoteAddress;
       const userAgent = req.headers['user-agent'] || 'unknown';
   
       let connection = null;
   
       try {
           // 1. Apple Identity Token verifizieren
           const payload = await appleSignin.verifyIdToken(identityToken, {
               audience: process.env.APPLE_CLIENT_ID, 
               ignoreExpiration: false, 
           });
   
           const { sub: appleSub, email } = payload;
   
           connection = await db.getConnection();
           await connection.beginTransaction();
   
           // 2. Suche nach bestehender Social-Auth Verknüpfung
           const [socialRows] = await connection.query(
               'SELECT user_id FROM user_social_auth WHERE provider = "apple" AND provider_id = ?',
               [appleSub]
           );
   
           let userId;
           let isNewUser = false; 
           let finalBuddyId;
   
           if (socialRows.length > 0) {
               // Bestehender Benutzer
               userId = socialRows[0].user_id;
               
               const [userStatusCheck] = await connection.query(
                   'SELECT status, is_deleted, buddy_id FROM users WHERE id = ?', 
                   [userId]
               );
   
               if (userStatusCheck.length > 0) {
                   const userDbStatus = userStatusCheck[0];
                   finalBuddyId = userDbStatus.buddy_id;
   
                   // Zugriff verweigern, wenn Konto blockiert ist
                   if (userDbStatus.status === 'blocked' && userDbStatus.is_deleted === 0) {
                       await connection.rollback(); 
                       return res.status(403).json({ 
                           success: false, 
                           error_code: 'ACCOUNT_BANNED'
                       });
                   }
   
                   // Reaktivierung bei Soft-Delete oder Update des FCM-Tokens
                   if (userDbStatus.is_deleted === 1) {
                       isNewUser = true; 
                       await connection.query(
                           'UPDATE users SET is_deleted = 0, deleted_at = NULL, status = "active", fcm_token = ? WHERE id = ?',
                           [fcm_token || null, userId]
                       );
                   } else {
                       await connection.query(
                           'UPDATE users SET fcm_token = ? WHERE id = ?',
                           [fcm_token || null, userId]
                       );
                   }
               }
           } else {
               // Neuregistrierung
               userId = uuidv4();
               finalBuddyId = generateBuddyId(); 
               isNewUser = true;
   
               // Stammdaten anlegen
               await connection.query(
                   'INSERT INTO users (id, buddy_id, email, first_name, status, accepted_terms_at, fcm_token) VALUES (?, ?, ?, ?, "active", NOW(), ?)',
                   [userId, finalBuddyId, email, first_name || 'Apple User', fcm_token || null]
               );
   
               // Provider-Verknüpfung anlegen
               await connection.query(
                   'INSERT INTO user_social_auth (user_id, provider, provider_id) VALUES (?, "apple", ?)',
                   [userId, appleSub]
               );
   
               // Initialen Standort-Eintrag erstellen
               await connection.query(
                   'INSERT INTO user_locations (user_id, lat, lng) VALUES (?, 0, 0)',
                   [userId]
               );
           }
   
           // 3. Authentifizierungstokens erstellen
           const accessToken = jwt.sign(
               { id: userId, email, role: 'user', jti: crypto.randomUUID() },
               process.env.JWT_ACCESS_SECRET,
               { expiresIn: '15m', issuer: process.env.JWT_ISSUER || 'imsafetoday.com', audience: 'mobile-app' }
           );
   
           const refreshToken = jwt.sign(
               { id: userId, device_id },
               process.env.JWT_REFRESH_SECRET,
               { expiresIn: '365d', issuer: process.env.JWT_ISSUER || 'imsafetoday.com' }
           );
   
           // 4. Sitzungsverwaltung (Refresh Token Persistenz)
           await connection.query(
               'DELETE FROM refresh_tokens WHERE user_id = ? AND device_id = ?',
               [userId, device_id]
           );
   
           const expiresAt = new Date();
           expiresAt.setDate(expiresAt.getDate() + 365);
   
           await connection.query(
               'INSERT INTO refresh_tokens (user_id, token_hash, device_id, user_agent, ip_address, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
               [userId, hashToken(refreshToken), device_id, userAgent, ipAddress, expiresAt]
           );
   
           await connection.commit();
   
           res.json({
               success: true,
               is_new_user: isNewUser, 
               accessToken,
               refreshToken,
               user: { 
                   id: userId, 
                   buddy_id: finalBuddyId,
                   email, 
                   firstName: first_name || 'Apple User' 
               }
           });
   
       } catch (error) {
           if (connection) await connection.rollback();
           console.error("--- APPLE_LOGIN_ERROR ---");
           console.error(error);
   
           res.status(500).json({ 
               success: false, 
               error_code: 'INTERNAL_ERROR', 
               message: error.message 
           });
       } finally {
           if (connection) connection.release();
       }
   });


router.post('/refresh', async (req, res) => {
    const { refreshToken } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress;
    const userAgent = req.headers['user-agent'] || 'unknown';

    // 1. JWT Validierung (Kryptografische Prüfung)
    let decoded;
    try {
        decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    } catch (err) {
        return res.status(403).json({ success: false, error_code: 'INVALID_TOKEN' });
    }

    let connection = null;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        // 2. Hash abgleichen & DB-Sperre setzen (Race Condition Schutz)
        const sentTokenHash = hashToken(refreshToken);
        const [rows] = await connection.query(
            'SELECT id, user_id FROM refresh_tokens WHERE token_hash = ? FOR UPDATE',
            [sentTokenHash]
        );

        // 🚨 REUSE DETECTION: Token ist valide, aber nicht (mehr) in der DB
        if (rows.length === 0) {
            logger.logger.warn(`🚨 Security Alert: Refresh Token Reuse! User: ${decoded.id}`);
            await connection.query('DELETE FROM refresh_tokens WHERE user_id = ?', [decoded.id]);
            await connection.commit();
            return res.status(403).json({ success: false, error_code: 'TOKEN_REUSE_DETECTED' });
        }

        const storedToken = rows[0];

        // 3. User Check (Status-Prüfung erweitert um is_deleted)
        const [users] = await connection.query('SELECT status, is_deleted, email FROM users WHERE id = ?', [decoded.id]);
        if (users.length === 0 || users[0].status === 'blocked' || users[0].is_deleted === 1) {
            await connection.rollback();
            return res.status(403).json({ success: false, error_code: 'USER_BLOCKED' });
        }
        
        const user = users[0];

        // 4. ROTATION: Alt löschen, Neu erstellen
        await connection.query('DELETE FROM refresh_tokens WHERE id = ?', [storedToken.id]);

        const newAccessToken = jwt.sign(
            { id: decoded.id, email: user.email, role: user.role || 'user', jti: crypto.randomUUID() },
            process.env.JWT_ACCESS_SECRET,
            { expiresIn: '15m', issuer:process.env.JWT_ISSUER || 'imsafetoday.com', audience: 'mobile-app' }
        );

        const newRefreshToken = jwt.sign(
            { id: decoded.id, device_id: decoded.device_id },
            process.env.JWT_REFRESH_SECRET,
            { expiresIn: '365d', issuer: process.env.JWT_ISSUER || 'imsafetoday.com' }
        );

        // 5. Neuen Hash speichern
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 365);

        await connection.query(
            'INSERT INTO refresh_tokens (user_id, token_hash, device_id, user_agent, ip_address, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            [decoded.id, hashToken(newRefreshToken), decoded.device_id, userAgent, ipAddress, expiresAt]
        );

        await connection.commit();

        res.json({
            success: true,
            accessToken: newAccessToken,
            refreshToken: newRefreshToken
        });

    } catch (error) {
        if (connection) await connection.rollback();
        logger.logger.error('Refresh Error', { error: error.message });
        res.status(500).json({ success: false, error_code: 'SERVER_ERROR' });
    } finally {
        if (connection) connection.release();
    }
});

/* ───────────────────────────────────────────────────────────
   🚪 LOGOUT
   Features: Hashing, Silent Fail (Security Best Practice)
   ─────────────────────────────────────────────────────────── */
router.post('/logout', async (req, res) => {
    const { refreshToken } = req.body;
    
    console.log("DEBUG: /logout Aufruf"); // DEBUG

    // Auch wenn kein Token kommt, sagen wir "Erfolg", um keine Infos zu leaken
    if (!refreshToken) return res.status(200).json({ success: true, message: 'Logged out' });

    try {
        // Hash bilden, da wir in der DB nur Hashes haben
        const tokenHash = hashToken(refreshToken);

        // Token entfernen
        // (Hier brauchen wir keine Transaktion, da es ein einzelner Atomic Delete ist)
        await db.query('DELETE FROM refresh_tokens WHERE token_hash = ?', [tokenHash], true);

        res.status(200).json({ success: true, message: 'Logged out' });

    } catch (e) {
        console.error("Logout Error:", e);
        // User soll nicht merken, dass es einen Fehler gab
        res.status(200).json({ success: true, message: 'Logged out' });
    }
});



module.exports = router;