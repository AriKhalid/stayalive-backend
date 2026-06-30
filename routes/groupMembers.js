const express = require('express');
const router = express.Router();
const db = require('../db/db');
const validate = require('../middleware/validation'); 
const schemas = require('../db/validationSchemas');




/* ───────────────────────────────────────────────────────────
   POST /join - Einer Gruppe via Invite-Code beitreten UNNÖTIGER CODE GIBTS SCHON IN GROUPS
   ─────────────────────────────────────────────────────────── */
router.post('/join', validate(schemas.joinGroup), async (req, res) => {
    const userId = req.user?.id;

    if (!userId) {
        return res.status(401).json({ success: false, error_code: 'UNAUTHORIZED' });
    }

    const { invite_code } = req.body;

    try {
        // 1. Gruppe anhand des Codes suchen und Aktivitätsstatus prüfen
        const groupQuery = await db.query(
            'SELECT id, name, is_active FROM groups WHERE invite_code = ?', 
            [invite_code]
        );
        
        // Kompatibilitäts-Anpassung für verschiedene MySQL/MariaDB Wrapper
        const groups = Array.isArray(groupQuery) && Array.isArray(groupQuery[0]) ? groupQuery[0] : groupQuery;

        if (!groups || groups.length === 0) {
            return res.status(404).json({ success: false, error_code: 'GROUP_NOT_FOUND' });
        }

        const group = groups[0];

        if (!group.is_active) {
            return res.status(403).json({ success: false, error_code: 'GROUP_INACTIVE' });
        }

        const groupId = group.id;

        // 2. Prüfen, ob der Nutzer bereits Mitglied in dieser Gruppe ist
        const memberQuery = await db.query(
            'SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ?',
            [groupId, userId]
        );

        const members = Array.isArray(memberQuery) && Array.isArray(memberQuery[0]) ? memberQuery[0] : memberQuery;

        if (members && members.length > 0) {
            return res.status(409).json({ success: false, error_code: 'ALREADY_MEMBER' });
        }

        // 3. Nutzer als 'member' zur Gruppe hinzufügen
        // last_checkin_at wird durch den DEFAULT CURRENT_TIMESTAMP der DB automatisch gesetzt
        await db.query(
            `INSERT INTO group_members (group_id, user_id, role) 
             VALUES (?, ?, 'member')`,
            [groupId, userId]
        );

        res.status(200).json({
            success: true,
            message: 'Erfolgreich der Gruppe beigetreten',
            data: {
                group_id: groupId,
                name: group.name,
                role: 'member'
            }
        });

    } catch (error) {
        console.error('❌ Fehler bei POST /join:', error.message);
        res.status(500).json({ success: false, error_code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;