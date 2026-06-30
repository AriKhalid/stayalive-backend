const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../db/db');
const validate = require('../middleware/validation'); 
const schemas = require('../db/validationSchemas');

// Hilfsfunktion: 10-stelligen alphanumerischen Code generieren
const crypto = require('crypto');

const generateInviteCode = () => {
    // Wir entfernen: 0, O, I, 1, L (Verwechslungsgefahr)
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; 
    let code = '';
    const bytes = crypto.randomBytes(10); // Sicherer als Math.random
    
    for (let i = 0; i < 10; i++) {
        code += chars.charAt(bytes[i] % chars.length);
    }
    return code;
};


/* ───────────────────────────────────────────────────────────
   POST /groups/create - Neue Gruppe erstellen
   ─────────────────────────────────────────────────────────── */
   router.post('/create', validate(schemas.createGroup), async (req, res) => {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });

    const { name, tag, checkin_interval_minutes } = req.body;
    const groupId = uuidv4();
    const connection = await db.getConnection(true);

    try {
        await connection.beginTransaction();

        let inviteCode;
        let isCreated = false;
        let attempts = 0;

        // Optimistische Strategie: Direkt Insert versuchen (Race-Condition-Safe durch DB Unique Index)
        while (!isCreated && attempts < 5) {
            attempts++;
            inviteCode = generateInviteCode();
            try {
                await connection.query(
                    `INSERT INTO groups (id, name, tag, creator_id, invite_code, checkin_interval_minutes) 
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [groupId, name, tag || null, userId, inviteCode, checkin_interval_minutes || 60]
                );
                isCreated = true;
            } catch (err) {
                if (err.errno === 1062 && attempts < 5) continue; // Duplicate Entry -> Neuer Versuch
                throw err;
            }
        }

        if (!isCreated) throw new Error('COULD_NOT_GENERATE_UNIQUE_CODE');

        // Fix Admin-Bug: last_checkin_at auf NOW() setzen
        await connection.query(
            `INSERT INTO group_members (group_id, user_id, role, last_checkin_at) 
             VALUES (?, ?, 'admin', NOW())`,
            [groupId, userId]
        );

        await connection.commit();
        res.status(201).json({ 
            success: true, 
            data: { id: groupId, name, invite_code: inviteCode } 
        });

    } catch (error) {
        await connection.rollback();
        console.error('❌ Fehler bei CREATE:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    } finally {
        connection.release();
    }
});


router.get('/list', async (req, res) => {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });

    const { tag } = req.query;
    try {
        // Wir definieren den Basis-Query
        let sql = `
            SELECT 
                g.id, g.name, g.tag, g.invite_code, g.checkin_interval_minutes, 
                g.creator_id, g.is_active, g.deleted_at,
                gm.role, gm.last_checkin_at,
                COUNT(all_members.user_id) AS member_count
            FROM groups g
            INNER JOIN group_members gm ON g.id = gm.group_id
            LEFT JOIN group_members all_members ON g.id = all_members.group_id
            WHERE gm.user_id = ? 
            AND (g.is_active = 1 OR (g.is_active = 0 AND g.deleted_at > DATE_SUB(NOW(), INTERVAL 7 DAY)))
        `;
        
        const params = [userId];

        // Falls ein Tag gefiltert wird
        if (tag) {
            sql += ` AND g.tag = ? `; // Leerzeichen am Ende wichtig!
            params.push(tag);
        }

        // GROUP BY und ORDER BY anhängen (beachte die Leerzeichen am Anfang der Strings!)
        sql += ` GROUP BY 
                    g.id, g.name, g.tag, g.invite_code, g.checkin_interval_minutes, 
                    g.creator_id, g.is_active, g.deleted_at, 
                    gm.role, gm.last_checkin_at `;
        
        sql += ` ORDER BY g.is_active DESC, g.created_at DESC `;

        const groups = await db.query(sql, params, false);

        res.status(200).json({ success: true, data: groups });
    } catch (error) {
        console.error('❌ Fehler bei GET_LIST:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});

/* ───────────────────────────────────────────────────────────
   GET /groups/:id - Details & Mitglieder (Slave DB)
   ─────────────────────────────────────────────────────────── */
   router.get('/:id', validate(schemas.groupIdParam), async (req, res) => {
    const userId = req.user?.id;
    const groupId = req.params.id;

    try {
        // 1. Berechtigung prüfen (Schlanker Query)
        const membership = await db.query(
            `SELECT gm.role FROM group_members gm
             JOIN groups g ON gm.group_id = g.id
             WHERE gm.group_id = ? AND gm.user_id = ? AND g.is_active = 1`,
            [groupId, userId], false
        );

        if (!membership || membership.length === 0) {
            return res.status(403).json({ success: false, error_code: 'NOT_A_MEMBER_OR_DELETED' });
        }

        // 2. Gruppen-Daten (Explizite Spalten statt SELECT *)
        const groupData = await db.query(
            `SELECT id, name, tag, invite_code, checkin_interval_minutes, created_at 
             FROM groups WHERE id = ?`, 
            [groupId], false
        );

        // 3. Mitglieder mit robuster Overdue-Logik (CASE WHEN)
        const members = await db.query(
            `SELECT u.id, u.first_name, gm.role, gm.last_checkin_at,
                CASE 
                    WHEN gm.last_checkin_at IS NULL THEN 1
                    WHEN DATE_ADD(gm.last_checkin_at, INTERVAL g.checkin_interval_minutes MINUTE) < NOW() THEN 1 
                    ELSE 0 
                END AS is_overdue
             FROM group_members gm
             JOIN users u ON gm.user_id = u.id
             JOIN groups g ON gm.group_id = g.id
             WHERE gm.group_id = ?`,
            [groupId], false
        );

        res.status(200).json({ 
            success: true, 
            data: { 
                group: groupData[0], 
                members,
                member_count: members.length 
            } 
        });

    } catch (error) {
        console.error('❌ Fehler bei GET_DETAILS:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* ───────────────────────────────────────────────────────────
   DELETE /groups/:id - Gruppe auflösen
   ─────────────────────────────────────────────────────────── */
   router.delete('/:id', validate(schemas.groupIdParam), async (req, res) => {
    const userId = req.user?.id;
    const groupId = req.params.id;

    try {
        const stats = await db.query(
            `SELECT g.creator_id, 
             (SELECT COUNT(*) FROM group_members WHERE group_id = ?) as member_count 
             FROM groups g WHERE g.id = ? AND g.is_active = 1`,
            [groupId, groupId], true
        );

        if (!stats || stats.length === 0) return res.status(404).json({ success: false, error_code: 'GROUP_NOT_FOUND' });
        if (stats[0].creator_id !== userId) return res.status(403).json({ success: false, error_code: 'NOT_THE_OWNER' });
        
        if (stats[0].member_count > 1) {
            return res.status(400).json({ success: false, error_code: 'TRANSFER_OWNERSHIP_REQUIRED' });
        }

        // UPDATE mit Code-Veränderung (_DEL_ + Timestamp)
        await db.query(
            `UPDATE groups 
             SET is_active = 0, 
                 deleted_at = NOW(), 
                 invite_code = CONCAT(invite_code, '_DEL_', UNIX_TIMESTAMP()) 
             WHERE id = ?`, 
            [groupId], true
        );

        res.status(200).json({ success: true, message: 'Gruppe aufgelöst.' });
    } catch (error) {
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});


/* ───────────────────────────────────────────────────────────
   POST /groups/join - Beitreten via Invite-Code (Master DB)
   ─────────────────────────────────────────────────────────── */
   router.post('/join', validate(schemas.joinGroup), async (req, res) => {
    const userId = req.user?.id;
    const { invite_code } = req.body;

    if (!userId) return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    if (!invite_code) return res.status(400).json({ success: false, error_code: 'INVITE_CODE_REQUIRED' });

    try {
        // 1. Gruppe finden
        const group = await db.query(
            'SELECT id FROM groups WHERE invite_code = ? AND is_active = 1', 
            [invite_code], true
        );

        if (!group || group.length === 0) {
            return res.status(404).json({ success: false, error_code: 'INVALID_CODE' });
        }

        const groupId = group[0].id;

        try {
            // 2. Beitritt versuchen
            // Dank UNIQUE(group_id, user_id) verhindert die DB den Doppel-Beitritt
            await db.query(
                'INSERT INTO group_members (group_id, user_id, role, last_checkin_at) VALUES (?, ?, "member", NOW())',
                [groupId, userId], true
            );

            res.status(200).json({ success: true, message: 'Beigetreten.' });

        } catch (insertError) {
            // Fehlercode 1062 = Duplicate Entry (User ist schon drin)
            if (insertError.errno === 1062) {
                return res.status(409).json({ success: false, error_code: 'ALREADY_MEMBER' });
            }
            throw insertError;
        }

    } catch (error) {
        console.error('❌ Fehler bei JOIN:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});

/* ───────────────────────────────────────────────────────────
   DELETE /groups/:id/leave - Verlassen (mit Auto-Kill bei letztem Admin)
   ─────────────────────────────────────────────────────────── */
   
   router.delete('/:id/leave', validate(schemas.groupIdParam), async (req, res) => {
    const userId = req.user?.id;
    const groupId = req.params.id;

    try {
        const stats = await db.query(
            `SELECT g.creator_id, 
             (SELECT COUNT(*) FROM group_members WHERE group_id = ?) as member_count 
             FROM groups g WHERE g.id = ? AND g.is_active = 1`,
            [groupId, groupId], true
        );

        if (!stats || stats.length === 0) return res.status(404).json({ success: false, error_code: 'GROUP_NOT_FOUND' });

        const { creator_id, member_count } = stats[0];

        if (creator_id === userId) {
            if (member_count > 1) {
                return res.status(403).json({ success: false, error_code: 'TRANSFER_OWNERSHIP_REQUIRED' });
            } else {
                // Letzter Admin geht -> Gruppe deaktivieren & Invite-Code "verbrennen"
                await db.query(
                    `UPDATE groups 
                     SET is_active = 0, 
                         deleted_at = NOW(), 
                         invite_code = CONCAT(invite_code, '_DEL_', UNIX_TIMESTAMP()) 
                     WHERE id = ?`, 
                    [groupId], true
                );
            }
        }

        await db.query('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [groupId, userId], true);
        res.status(200).json({ success: true, message: 'Gruppe verlassen.' });
    } catch (error) {
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* ───────────────────────────────────────────────────────────
   2. CLEANUP - Eine inaktive "Leiche" aus der Liste entfernen
   ─────────────────────────────────────────────────────────── */
   router.delete('/:id/cleanup', validate(schemas.groupIdParam), async (req, res) => {
    const userId = req.user?.id;
    const groupId = req.params.id;

    try {
        const group = await db.query(
            'SELECT is_active FROM groups WHERE id = ?',
            [groupId], true
        );

        // Wenn die Gruppe noch aktiv ist, darf man sie hier nicht "einfach so" löschen
        if (group && group.length > 0 && group[0].is_active === 1) {
            return res.status(400).json({ 
                success: false, 
                error_code: 'GROUP_STILL_ACTIVE',
                message: 'Aktive Gruppen müssen erst verlassen oder gelöscht werden.' 
            });
        }

        // Hier löschen wir einfach die Mitgliedschaft. 
        // Egal ob Creator oder Member – die Gruppe ist eh inaktiv.
        await db.query(
            'DELETE FROM group_members WHERE group_id = ? AND user_id = ?',
            [groupId, userId], true
        );

        res.status(200).json({ success: true, message: 'Eintrag aus Liste entfernt.' });
    } catch (error) {
        console.error('❌ Fehler bei CLEANUP:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});



/* ───────────────────────────────────────────────────────────
   PUT /groups/:id/transfer/:userId - Besitzrecht übertragen
   ─────────────────────────────────────────────────────────── */
   router.put('/:id/transfer/:userId', validate(schemas.groupMemberParams), async (req, res) => {
    const currentAdminId = req.user?.id;
    const groupId = req.params.id;
    const newAdminId = req.params.userId;

    console.log(`\n[DEBUG-TRANSFER] 🚀 Start: Gruppe ${groupId}`);
    console.log(`[DEBUG-TRANSFER] Von Admin: ${currentAdminId} zu User: ${newAdminId}`);

    const connection = await db.getConnection(true);
    try {
        await connection.beginTransaction();
        console.log(`[DEBUG-TRANSFER] 1. Transaktion gestartet`);

        // 1. Gruppe suchen & Besitzer prüfen
        // Wir nutzen [rows], um die Datensätze direkt aus dem MySQL-Paket zu entpacken
        const [rows] = await connection.query(
            'SELECT creator_id, is_active FROM groups WHERE id = ? AND is_active = 1', 
            [groupId]
        );
        
        console.log(`[DEBUG-TRANSFER] 2. Zeilen aus DB:`, rows);

        if (!rows || rows.length === 0) {
            console.warn(`[DEBUG-TRANSFER] ❌ Abbruch: Gruppe nicht gefunden oder inaktiv.`);
            await connection.rollback();
            return res.status(404).json({ success: false, error_code: 'GROUP_NOT_FOUND' });
        }

        const dbCreatorId = rows[0].creator_id;
        console.log(`[DEBUG-TRANSFER] 3. Creator in DB: ${dbCreatorId}`);
        
        if (dbCreatorId !== currentAdminId) {
            console.warn(`[DEBUG-TRANSFER] ❌ Abbruch: Nicht der Besitzer.`);
            await connection.rollback();
            return res.status(403).json({ success: false, error_code: 'NOT_THE_OWNER' });
        }

        // 2. Prüfen, ob der neue Admin überhaupt Mitglied der Gruppe ist
        const [memberRows] = await connection.query(
            'SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ?',
            [groupId, newAdminId]
        );
        
        console.log(`[DEBUG-TRANSFER] 4. Member-Check Ergebnis:`, memberRows);

        if (!memberRows || memberRows.length === 0) {
            console.warn(`[DEBUG-TRANSFER] ❌ Abbruch: Ziel-User ist kein Mitglied.`);
            await connection.rollback();
            return res.status(400).json({ success: false, error_code: 'TARGET_NOT_IN_GROUP' });
        }

        // 3. Datenbank-Updates (Besitz und Rollen)
        console.log(`[DEBUG-TRANSFER] 5. Führe SQL-Updates durch...`);
        
        // Haupttabelle: Besitzer ändern
        await connection.query(
            'UPDATE groups SET creator_id = ? WHERE id = ?', 
            [newAdminId, groupId]
        );

        // Mitgliedstabelle: Neuen Admin hochstufen
        await connection.query(
            'UPDATE group_members SET role = "admin" WHERE group_id = ? AND user_id = ?', 
            [groupId, newAdminId]
        );

        // Mitgliedstabelle: Alten Admin herabstufen
        await connection.query(
            'UPDATE group_members SET role = "member" WHERE group_id = ? AND user_id = ?', 
            [groupId, currentAdminId]
        );

        await connection.commit();
        console.log(`[DEBUG-TRANSFER] ✅ Erfolg: Transaction committet.\n`);
        
        res.status(200).json({ 
            success: true, 
            message: 'Besitz erfolgreich übertragen.' 
        });

    } catch (error) {
        if (connection) await connection.rollback();
        console.error('❌ [DEBUG-TRANSFER-ERROR]:', error);
        res.status(500).json({ 
            success: false, 
            error_code: 'INTERNAL_ERROR',
            details: error.message 
        });
    } finally {
        if (connection) connection.release();
        console.log(`[DEBUG-TRANSFER] 🏁 Verbindung freigegeben.`);
    }
});


/* ───────────────────────────────────────────────────────────
   PUT /groups/:id - Gruppeneinstellungen aktualisieren
   ─────────────────────────────────────────────────────────── */
   router.put('/:id', validate(schemas.updateGroup), async (req, res) => {
    const userId = req.user?.id;
    const groupId = req.params.id;
    const { name, tag, checkin_interval_minutes } = req.body;

    try {
        // 1. Berechtigung prüfen: Nur der Creator darf Einstellungen ändern
        const group = await db.query(
            'SELECT creator_id FROM groups WHERE id = ? AND is_active = 1',
            [groupId],
            true
        );

        if (!group || group.length === 0) {
            return res.status(404).json({ success: false, error_code: 'GROUP_NOT_FOUND' });
        }

        if (group[0].creator_id !== userId) {
            return res.status(403).json({ success: false, error_code: 'NOT_THE_OWNER' });
        }

        // 2. Update durchführen
        // COALESCE(?, field) bedeutet: Nimm den neuen Wert, außer er ist NULL, dann behalte den alten.
        await db.query(
            `UPDATE groups 
             SET name = COALESCE(?, name), 
                 tag = COALESCE(?, tag), 
                 checkin_interval_minutes = COALESCE(?, checkin_interval_minutes) 
             WHERE id = ?`,
            [name || null, tag || null, checkin_interval_minutes || null, groupId],
            true
        );

        res.status(200).json({ 
            success: true, 
            message: 'Gruppeneinstellungen erfolgreich aktualisiert.' 
        });

    } catch (error) {
        console.error('❌ Fehler bei UPDATE_GROUP_SETTINGS:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});




module.exports = router;