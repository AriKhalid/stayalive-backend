const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../db/db');
const validate = require('../middleware/validation'); 
const schemas = require('../db/validationSchemas');

/* ───────────────────────────────────────────────────────────
   📝 USER FEEDBACK mit Debug-Logs
   ─────────────────────────────────────────────────────────── */
router.post('/feedback', validate(schemas.feedback), async (req, res) => {
    console.log("------------------------------------------------");
    console.log("DEBUG [Feedback]: Request empfangen");
    
    const userId = req.user?.id; 

    if (!userId) {
        console.error("DEBUG [Feedback]: Fehler - Kein User im Request (Unauthorized)");
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    const { rating, comment, app_version } = req.body;
    console.log(`DEBUG [Feedback]: User: ${userId}, Rating: ${rating}, Version: ${app_version}`);

    try {
        const feedbackId = uuidv4();
        
        console.log("DEBUG [Feedback]: Schreibe in Datenbank...");
        await db.query(
            'INSERT INTO user_feedback (id, user_id, rating, comment, app_version) VALUES (?, ?, ?, ?, ?)',
            [feedbackId, userId, rating, comment || null, app_version || '1.0.0']
        );

        console.log("DEBUG [Feedback]: Erfolg!");
        console.log("------------------------------------------------");

        res.status(201).json({ success: true, message: 'Feedback gespeichert' });
    } catch (error) {
        console.error('❌ DEBUG [Feedback] Fehler:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* ───────────────────────────────────────────────────────────
   ✅ USER CHECK-IN (Der "I'm Safe" Button)
   ─────────────────────────────────────────────────────────── */
   router.post('/checkin', async (req, res) => {
    const userId = req.user?.id;

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        // Wir nutzen ein "Upsert" (Insert oder Update), falls der User 
        // noch gar keine Config-Zeile hat.
        const query = `
            INSERT INTO user_checkin_configs (user_id, last_checkin_at, next_checkin_at, current_status)
            VALUES (?, NOW(), DATE_ADD(NOW(), INTERVAL 1440 MINUTE), 'active')
            ON DUPLICATE KEY UPDATE
                last_checkin_at = NOW(),
                next_checkin_at = DATE_ADD(NOW(), INTERVAL checkin_interval_minutes MINUTE),
                current_status = 'active';
        `;

        await db.query(query, [userId]);

        // Wir holen den neuen Zeitstempel kurz zurück, um ihn der App zu bestätigen
        const [rows] = await db.query(
            'SELECT next_checkin_at FROM user_checkin_configs WHERE user_id = ?',
            [userId]
        );

        res.status(200).json({
            success: true,
            message: 'Check-in erfolgreich!',
            next_checkin_at: rows[0].next_checkin_at // Wichtig für die Anzeige in Flutter
        });

    } catch (error) {
        console.error('Check-in Error:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});
 

/* ───────────────────────────────────────────────────────────
   🔄 GET CHECK-IN STATUS (Für den Sync beim App-Start) akutelle  check in intervall und notfall pufferzeit kriegen
   ─────────────────────────────────────────────────────────── */
   router.get('/status', async (req, res) => {
    const userId = req.user?.id;

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        const result = await db.query(
            `SELECT 
                checkin_interval_minutes, 
                grace_period_minutes,
                last_checkin_at, 
                next_checkin_at, 
                current_status 
             FROM user_checkin_configs 
             WHERE user_id = ?`,
            [userId]
        );

        // SICHERE ABFRAGE: Macht es unabhängig vom verwendeten DB-Treiber
        const rows = Array.isArray(result[0]) ? result[0] : result;

        // Fall 1: Der User hat noch keinen Eintrag in der Tabelle.
        if (!rows || rows.length === 0) {
            return res.status(200).json({
                success: true,
                data: {
                    is_configured: false,
                    current_status: 'pending',
                    next_checkin_at: null
                }
            });
        }

        // Fall 2: Der User ist aktiv und wir senden seine aktuellen Zeiten zurück.
        res.status(200).json({
            success: true,
            data: {
                is_configured: true,
                checkin_interval_minutes: rows[0].checkin_interval_minutes,
                grace_period_minutes: rows[0].grace_period_minutes,
                last_checkin_at: rows[0].last_checkin_at,
                next_checkin_at: rows[0].next_checkin_at,
                current_status: rows[0].current_status
            }
        });

    } catch (error) {
        console.error('Get Status Error:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* ───────────────────────────────────────────────────────────
   ⚙️ SET CHECK-IN CONFIG (Setup für Intervall & Pufferzeit) unter profile benachrichtigung 
   ─────────────────────────────────────────────────────────── */
   router.post('/config', validate(schemas.checkinConfig), async (req, res) => {
    const userId = req.user?.id;
    const { checkin_interval_minutes, grace_period_minutes } = req.body;

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        // SICHERE ABFRAGE: Vermeidet den Destructuring-Fehler bei leeren Arrays
        const result = await db.query('SELECT * FROM user_checkin_configs WHERE user_id = ?', [userId]);
        const existingRows = Array.isArray(result[0]) ? result[0] : result;

        if (!existingRows || existingRows.length === 0) {
            // Fall 1: Ersterstellung. Fehlende Werte werden durch Standardwerte ersetzt.
            const interval = checkin_interval_minutes ?? 1440;
            const grace = grace_period_minutes ?? 60;

            await db.query(`
                INSERT INTO user_checkin_configs 
                (user_id, checkin_interval_minutes, grace_period_minutes, last_checkin_at, next_checkin_at, current_status)
                VALUES (?, ?, ?, NOW(), DATE_ADD(NOW(), INTERVAL ? MINUTE), 'active')
            `, [userId, interval, grace, interval]);

        } else {
            // Fall 2: Partielles Update. Nur übergebene Werte werden aktualisiert.
            const updates = [];
            const values = [];

            if (checkin_interval_minutes !== undefined) {
                updates.push('checkin_interval_minutes = ?');
                updates.push('next_checkin_at = DATE_ADD(last_checkin_at, INTERVAL ? MINUTE)');
                values.push(checkin_interval_minutes, checkin_interval_minutes);
            }

            if (grace_period_minutes !== undefined) {
                updates.push('grace_period_minutes = ?');
                values.push(grace_period_minutes);
            }

            values.push(userId);

            if (updates.length > 0) {
                await db.query(`UPDATE user_checkin_configs SET ${updates.join(', ')} WHERE user_id = ?`, values);
            }
        }

        // SICHERES ZURÜCKGEBEN
        const finalResult = await db.query(
            'SELECT checkin_interval_minutes, grace_period_minutes, next_checkin_at FROM user_checkin_configs WHERE user_id = ?',
            [userId]
        );
        const finalRows = Array.isArray(finalResult[0]) ? finalResult[0] : finalResult;

        res.status(200).json({
            success: true,
            data: finalRows[0]
        });

    } catch (error) {
        console.error('Config Setup Error:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



module.exports = router;