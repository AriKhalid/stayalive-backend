// 2. Backend-Routen für Benutzereinstellungen (z.B. in routes/user.js)
const express = require('express');
const router = express.Router();
const db = require('../db/db');
const validate = require('../middleware/validation'); 
const schemas = require('../db/validationSchemas');
const crypto = require('crypto'); 


/* * ROUTE: PUT /api/usersettings/name
 * ZWECK: Aktualisiert den Vornamen des Nutzers.
 * LOGIK: Ändert den 'first_name' in der users-Tabelle für die aktuelle User-ID.
 */
   router.put('/name', validate(schemas.updateName), async (req, res) => {
    const userId = req.user?.id;
    const { first_name } = req.body;

    console.log(`[DEBUG] Update Name gestartet - User-ID: ${userId}, Neuer Name: ${first_name}`);

    if (!userId) {
        console.warn('[DEBUG] Update Name abgebrochen: Keine User-ID gefunden (Unauthorized)');
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        const [result] = await db.query(
            'UPDATE users SET first_name = ? WHERE id = ?', 
            [first_name, userId]
        );

        console.log(`[DEBUG] DB-Update erfolgreich. Betroffene Zeilen: ${result.affectedRows}`);

        res.status(200).json({ 
            success: true, 
            message: 'Name erfolgreich aktualisiert.',
            data: { first_name }
        });

    } catch (error) {
        console.error('[DEBUG] Update Name Fehler im Try-Catch:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* * ROUTE: PUT /api/usersettings/language
 * ZWECK: Speichert die bevorzugte Sprache (z. B. 'de' oder 'en').
 * LOGIK: Nutzt 'isWrite = true', um die Änderung sofort auf dem Master-Server zu sichern.
 * WICHTIG: Bestimmt die Sprache für zukünftige Notfall-Emails an externe Kontakte.
 */
router.put('/language', validate(schemas.updateLanguage), async (req, res) => {
    const userId = req.user?.id;
    const { language } = req.body;

    console.log(`[DEBUG] Update Language gestartet: User ${userId} -> ${language}`);

    try {
        // WICHTIG: 
        // 1. Kein [ ] um result, da dein db.query helper das schon intern macht.
        // 2. Den 3. Parameter auf 'true' setzen (isWrite), damit der Master-Pool genutzt wird!
        const result = await db.query(
            'UPDATE users SET language = ? WHERE id = ?', 
            [language, userId],
            true // <--- isWrite = true für den Master-Pool!
        );

        // Bei mysql2 ist 'affectedRows' direkt im result-Objekt
        const affectedRows = result?.affectedRows || 0;

        console.log(`[DEBUG] DB-Update erfolgreich. Betroffene Zeilen: ${affectedRows}`);

        // Falls die ID nicht existiert (unwahrscheinlich, aber sicher ist sicher)
        if (affectedRows === 0) {
            return res.status(404).json({ 
                success: false, 
                error_code: 'USER_NOT_FOUND' 
            });
        }

        res.status(200).json({ 
            success: true, 
            message: 'Sprache erfolgreich aktualisiert.',
            data: { language }
        });

    } catch (error) {
        console.error('❌ [DEBUG] KRITISCHER FEHLER beim DB-Update:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* * ROUTE: POST /api/usersettings/complete-onboarding
 * ZWECK: Markiert das Tutorial/Intro als abgeschlossen.
 * LOGIK: Setzt 'onboarding_completed' auf 1, damit die Einführungstour nicht erneut erscheint.
 */
router.post('/complete-onboarding', async (req, res) => {
    const userId = req.user?.id;

    try {
        await db.query(
            'UPDATE users SET onboarding_completed = 1 WHERE id = ?',
            [userId]
        );

        res.status(200).json({ 
            success: true, 
            message: 'Onboarding erfolgreich abgeschlossen.' 
        });
    } catch (error) {
        console.error('[DEBUG] Fehler beim Onboarding-Abschluss:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});





/* * ROUTE: GET /api/usersettings/profile
 * ZWECK: Lädt die persönlichen Profildaten des Nutzers.
 * DATEN: Liefert Vorname, Email, Sprache und die 6-stellige Buddy-ID zurück.
 */
   router.get('/profile', async (req, res) => {
    const userId = req.user?.id;

    try {
        const results = await db.query(
            'SELECT id, email, first_name, buddy_id, language, created_at FROM users WHERE id = ?',
            [userId],
            false // Reiner Lesezugriff
        );

        if (!results || results.length === 0) {
            return res.status(404).json({ 
                success: false, 
                error_code: 'USER_NOT_FOUND' 
            });
        }

        res.status(200).json({ 
            success: true, 
            data: results[0] 
        });

    } catch (error) {
        console.error('[DATABASE] Fehler beim Laden des Profils:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});

/* ───────────────────────────────────────────────────────────
   🗑️ KONTO LÖSCHEN (Soft Delete)
   ─────────────────────────────────────────────────────────── */
   router.delete('/account', async (req, res) => {
    const userId = req.user?.id;

    console.log(`[DEBUG] Konto löschen angefordert - User-ID: ${userId}`);

    if (!userId) {
        console.warn('[DEBUG] Konto löschen abgebrochen: Keine User-ID gefunden (Unauthorized)');
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        // Soft Delete: Markiert das Konto als gelöscht
        console.log(`[DEBUG] Markiere User ${userId} als gelöscht (is_deleted = 1)...`);
        
        // FIX: Eckige Klammern entfernt!
        const userResult = await db.query(
            `UPDATE users 
             SET is_deleted = 1, 
                 deleted_at = NOW(), 
                 status = 'blocked' 
             WHERE id = ?`, 
            [userId]
        );

        // Alle aktiven Sessions/Refresh-Tokens entfernen
        console.log(`[DEBUG] Lösche aktive Sessions für User ${userId}...`);
        
        // FIX: Eckige Klammern entfernt!
        const tokenResult = await db.query('DELETE FROM refresh_tokens WHERE user_id = ?', [userId]);

        // Fallback fürs Logging, falls das Objekt anders aufgebaut ist
        const userRows = userResult?.affectedRows || userResult?.[0]?.affectedRows || 'OK';
        const tokenRows = tokenResult?.affectedRows || tokenResult?.[0]?.affectedRows || 'OK';

        console.log(`[DEBUG] Löschvorgang beendet. User-Zeilen: ${userRows}, Gelöschte Tokens: ${tokenRows}`);

        res.status(200).json({ 
            success: true, 
            message: 'Konto wurde zur Löschung markiert und deaktiviert.' 
        });

    } catch (error) {
        console.error('[DEBUG] Delete Account Fehler im Try-Catch:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* * * * * * * * * * * * * * * * * * * * * * * * * * * * * * 
Interne Verbindungen (App-zu-App)
*/



/* * ROUTE: GET /api/usersettings/find/:buddyId
 * ZWECK: Sucht einen anderen App-Nutzer über seine 6-stellige Buddy-ID.
 * SCHUTZ: Prüft, ob der Nutzer existiert und ob man versucht, sich selbst hinzuzufügen.
 */
   router.get('/find/:buddyId', async (req, res) => {
    const { buddyId } = req.params;
    const currentUserId = req.user?.id;

    console.log(`[DEBUG] Suche User mit Buddy-ID: ${buddyId} (Anfrage von: ${currentUserId})`);

    try {
        // Suche nach einem aktiven, nicht gelöschten Nutzer
        const results = await db.query(
            'SELECT id, first_name, buddy_id FROM users WHERE buddy_id = ? AND is_deleted = 0 AND status = "active"',
            [buddyId],
            false // Reiner Lesezugriff
        );

        // Prüfen, ob ein Nutzer gefunden wurde
        if (!results || results.length === 0) {
            console.log(`[DEBUG] Suche beendet: Keine Übereinstimmung für ID ${buddyId}.`);
            return res.status(404).json({ 
                success: false, 
                error_code: 'USER_NOT_FOUND',
                message: 'Kein Nutzer mit dieser Buddy-ID gefunden.' 
            });
        }

        const foundUser = results[0];

        // Eigenschutz: Der anfragende User darf sich nicht selbst finden
        if (foundUser.id === currentUserId) {
            console.warn(`[DEBUG] Suche abgebrochen: User hat versucht, sich selbst über Buddy-ID zu finden.`);
            return res.status(400).json({ 
                success: false, 
                error_code: 'CANNOT_ADD_SELF',
                message: 'Du kannst dich nicht selbst als Notfallkontakt hinzufügen.' 
            });
        }

        console.log(`[DEBUG] User gefunden: ${foundUser.first_name} (${foundUser.id})`);

        // Erfolg: Rückgabe von Name und Buddy-ID
        // Die interne 'id' senden wir mit, damit die App diese für die Einladungs-Route nutzen kann
        res.status(200).json({ 
            success: true, 
            data: {
                id: foundUser.id,
                first_name: foundUser.first_name,
                buddy_id: foundUser.buddy_id
            }
        });

    } catch (error) {
        console.error('[DEBUG] Fehler bei der Buddy-Suche:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* * ROUTE: POST /api/usersettings/invite
 * ZWECK: Sendet eine Kontaktanfrage an einen anderen App-Nutzer.
 * STATUS: Erstellt einen Eintrag in 'user_connections' mit dem Status 'pending'.
 */
   router.post('/invite', async (req, res) => {
    const requesterId = req.user?.id; // Der Schützling (Sender)
    const targetId = req.body.contact_id; // Der Beschützer (Empfänger)

    try {
        // 1. Prüfen, ob bereits eine Verbindung existiert
        const existing = await db.query(
            'SELECT status FROM user_connections WHERE user_id = ? AND contact_id = ?',
            [requesterId, targetId]
        );

        if (existing.length > 0) {
            return res.status(400).json({ 
                success: false, 
                error_code: 'CONNECTION_EXISTS',
                message: 'Einladung wurde bereits gesendet oder besteht schon.' 
            });
        }

        // 2. Verbindung in DB anlegen (Status: pending)
        await db.query(
            'INSERT INTO user_connections (user_id, contact_id, is_emergency_contact, status) VALUES (?, ?, 1, "pending")',
            [requesterId, targetId],
            true // isWrite = true
        );

        // 3. Name des Senders für die Push-Nachricht holen
        const userRow = await db.query('SELECT first_name FROM users WHERE id = ?', [requesterId]);
        const senderName = userRow[0]?.first_name || 'Jemand';

        // HINWEIS: Hier würdest du jetzt deine Push-Logik aufrufen
        // sendPushNotification(targetId, "Neue Anfrage", `${senderName} möchte dich als Notfallkontakt.`);

        res.status(200).json({ 
            success: true, 
            message: 'Einladung erfolgreich gesendet.' 
        });

    } catch (error) {
        console.error('❌ Fehler bei Connection-Invite:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});




/* ───────────────────────────────────────────────────────────
   👥 ALLE NOTFALLKONTAKTE ABRUFEN
   Route: GET /api/usersettings/connections
   ─────────────────────────────────────────────────────────── */
   router.get('/connections', async (req, res) => {
    const userId = req.user?.id;

    try {
        // Wir holen die Details der Kontakte (Name, Buddy-ID) und den Status der Verbindung
        const results = await db.query(
            `SELECT 
                u.id, 
                u.first_name, 
                u.buddy_id, 
                uc.status, 
                uc.is_emergency_contact,
                uc.created_at
             FROM user_connections uc
             JOIN users u ON uc.contact_id = u.id
             WHERE uc.user_id = ? AND u.is_deleted = 0`,
            [userId],
            false
        );

        res.status(200).json({ 
            success: true, 
            data: results 
        });

    } catch (error) {
        console.error('[DATABASE] Fehler beim Laden der Verbindungen:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});





/* ───────────────────────────────────────────────────────────
   📥 EINGEHENDE ANFRAGEN ABRUFEN
   Anfragen von anderen, die MICH als Beschützer wollen
   ─────────────────────────────────────────────────────────── */
   router.get('/requests/received', async (req, res) => {
    const userId = req.user?.id;

    try {
        const results = await db.query(
            `SELECT 
                uc.id AS connection_id,
                u.id AS requester_id,
                u.first_name,
                u.buddy_id,
                uc.created_at
             FROM user_connections uc
             JOIN users u ON uc.user_id = u.id
             WHERE uc.contact_id = ? AND uc.status = 'pending' AND u.is_deleted = 0`,
            [userId],
            false
        );

        res.status(200).json({ success: true, data: results });
    } catch (error) {
        console.error('[DEBUG] Fehler bei empfangenen Anfragen:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* ───────────────────────────────────────────────────────────
   ✅ ANFRAGE BEANTWORTEN
   Status auf 'accepted' setzen oder Verbindung löschen
   ─────────────────────────────────────────────────────────── */
   router.put('/requests/respond', async (req, res) => {
    const userId = req.user?.id; // Zur Sicherheit, dass man nur eigene Anfragen bearbeitet
    const { connection_id, action } = req.body; // action: 'accept' oder 'decline'

    try {
        if (action === 'accept') {
            await db.query(
                'UPDATE user_connections SET status = "accepted" WHERE id = ? AND contact_id = ?',
                [connection_id, userId],
                true
            );
            return res.status(200).json({ success: true, message: 'Anfrage angenommen.' });
        } else {
            await db.query(
                'DELETE FROM user_connections WHERE id = ? AND contact_id = ?',
                [connection_id, userId],
                true
            );
            return res.status(200).json({ success: true, message: 'Anfrage abgelehnt.' });
        }
    } catch (error) {
        console.error('[DEBUG] Fehler beim Beantworten der Anfrage:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* ───────────────────────────────────────────────────────────
   🛡️ LISTE: PERSONEN, DIE ICH BESCHÜTZE
   Alle Personen, die mich als Notfallkontakt akzeptiert haben
   ─────────────────────────────────────────────────────────── */
   router.get('/protector-of', async (req, res) => {
    const userId = req.user?.id;

    try {
        const results = await db.query(
            `SELECT 
                u.id, 
                u.first_name, 
                u.buddy_id, 
                uc.status,
                uc.created_at
             FROM user_connections uc
             JOIN users u ON uc.user_id = u.id
             WHERE uc.contact_id = ? AND uc.status = 'accepted' AND u.is_deleted = 0`,
            [userId],
            false
        );

        res.status(200).json({ success: true, data: results });
    } catch (error) {
        console.error('[DEBUG] Fehler beim Laden der Schutzbefohlenen:', error);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* * ROUTE: DELETE /api/usersettings/connection/:connectionId
 * ZWECK: Löscht eine bestehende Verbindung zwischen zwei App-Nutzern.
 * SICHERHEIT: Prüft, ob der anfragende Nutzer Teil dieser Verbindung (User oder Kontakt) ist.
 */
   router.delete('/connection/:connectionId', async (req, res) => {
    const userId = req.user?.id;
    const { connectionId } = req.params;

    console.log(`[DEBUG] Löschen der Verbindung angefordert: ID ${connectionId} durch User ${userId}`);

    try {
        // Sicherheitscheck: Die Verbindung wird nur gelöscht, wenn der User Teil davon ist
        const result = await db.query(
            'DELETE FROM user_connections WHERE id = ? AND (user_id = ? OR contact_id = ?)',
            [connectionId, userId, userId],
            true // isWrite = true
        );

        if (result.affectedRows === 0) {
            console.warn(`[DEBUG] Löschen fehlgeschlagen: Verbindung nicht gefunden oder keine Berechtigung.`);
            return res.status(404).json({ 
                success: false, 
                error_code: 'CONNECTION_NOT_FOUND',
                message: 'Verbindung konnte nicht gefunden oder nicht gelöscht werden.' 
            });
        }

        console.log(`[DEBUG] Verbindung ${connectionId} erfolgreich gelöscht.`);
        res.status(200).json({ 
            success: true, 
            message: 'Verbindung erfolgreich entfernt.' 
        });

    } catch (error) {
        console.error('[DEBUG] Fehler beim Löschen der Verbindung:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* *  * * * * * * * * * * * * * * * * * * * * * * * * * * * * * *
 * * * * EXTERNAL BEREICH
 * * * *
*/



/* * ROUTE: POST /api/usersettings/external/add
 * ZWECK: Fügt einen Kontakt hinzu, der keine App nutzt (Email/Telefon).
 * LOGIK: Erzeugt ein 'confirmation_token' für das Double-Opt-In-Verfahren.
 * STATUS: Der Kontakt muss erst über einen Link in der Email bestätigen (wird 'confirmed').
 */
   router.post('/external/add', async (req, res) => {
    const userId = req.user?.id;
    const { name, email, phone } = req.body;

    console.log(`[DEBUG] Externen Kontakt hinzufügen: ${name} (${email}) für User ${userId}`);

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    // Einfache Validierung
    if (!name || (!email && !phone)) {
        return res.status(400).json({ 
            success: false, 
            message: 'Name und mindestens eine Kontaktmöglichkeit (E-Mail oder Telefon) erforderlich.' 
        });
    }

    try {
        // 1. Eindeutiges Token für den Double-Opt-In generieren
        const token = crypto.randomBytes(32).toString('hex');

        // 2. In die DB schreiben (Status ist standardmäßig 'pending')
        const result = await db.query(
            `INSERT INTO external_contacts 
             (user_id, name, email, phone, confirmation_token, status, is_emergency_contact) 
             VALUES (?, ?, ?, ?, ?, 'pending', 1)`,
            [userId, name, email, phone, token],
            true // isWrite = true
        );

        console.log(`[DEBUG] Externer Kontakt erfolgreich angelegt. ID: ${result.insertId}`);

        /* HINWEIS: Hier kommt später der Email-Service rein:
           await mailService.sendConfirmationEmail(email, name, req.user.first_name, token);
        */

        res.status(201).json({
            success: true,
            message: 'Kontakt wurde angelegt. Eine Bestätigungsanfrage wird versandt.',
            data: {
                id: result.insertId,
                name,
                status: 'pending'
            }
        });

    } catch (error) {
        console.error('[DEBUG] Fehler beim Hinzufügen des externen Kontakts:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* * ROUTE: GET /api/usersettings/external
 * ZWECK: Ruft alle manuell angelegten externen Notfallkontakte ab.
 * INFO: Wichtig für die Anzeige, ob ein Kontakt bereits bestätigt ('confirmed') hat oder noch aussteht ('pending').
 */
   router.get('/external', async (req, res) => {
    const userId = req.user?.id;

    console.log(`[DEBUG] Externe Kontakte laden für User: ${userId}`);

    try {
        const results = await db.query(
            `SELECT 
                id, 
                name, 
                email, 
                phone, 
                status, 
                is_emergency_contact,
                confirmed_at,
                created_at
             FROM external_contacts 
             WHERE user_id = ?`,
            [userId],
            false // Reiner Lesezugriff
        );

        res.status(200).json({ 
            success: true, 
            data: results 
        });

    } catch (error) {
        console.error('[DATABASE] Fehler beim Laden der externen Kontakte:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* * ROUTE: DELETE /api/usersettings/external/:id
 * ZWECK: Entfernt einen externen Notfallkontakt (Email/Telefon).
 * SICHERHEIT: Löscht nur, wenn der Kontakt auch wirklich dem anfragenden User gehört.
 */
router.delete('/external/:id', async (req, res) => {
    const userId = req.user?.id;
    const contactId = req.params.id;

    console.log(`[DEBUG] Externen Kontakt löschen: ID ${contactId} durch User ${userId}`);

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    try {
        // Wir löschen den Kontakt nur, wenn die ID existiert UND die user_id übereinstimmt
        const result = await db.query(
            'DELETE FROM external_contacts WHERE id = ? AND user_id = ?',
            [contactId, userId],
            true // isWrite = true
        );

        if (result.affectedRows === 0) {
            console.warn(`[DEBUG] Löschen fehlgeschlagen: Kontakt ${contactId} nicht gefunden oder keine Berechtigung.`);
            return res.status(404).json({ 
                success: false, 
                error_code: 'CONTACT_NOT_FOUND',
                message: 'Kontakt konnte nicht gefunden oder nicht gelöscht werden.' 
            });
        }

        console.log(`[DEBUG] Externer Kontakt ${contactId} erfolgreich gelöscht.`);
        res.status(200).json({ 
            success: true, 
            message: 'Externer Kontakt erfolgreich entfernt.' 
        });

    } catch (error) {
        console.error('[DEBUG] Fehler beim Löschen des externen Kontakts:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



module.exports = router;