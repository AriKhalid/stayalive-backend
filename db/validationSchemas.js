const { z } = require('zod');

// Hilfs-Schema für UUIDs (zentral definiert)
const uuidSchema = z.string().uuid('Ungültiges ID-Format');

const schemas = {
  // ───────────────────────────────────────────────────────────
  // 1. AUTHENTIFIZIERUNG & PROFIL
  // ───────────────────────────────────────────────────────────
  register: z.object({
    body: z.object({
      email: z.string().email('Ungültige E-Mail Adresse'),
      first_name: z.string().trim().min(2, 'Vorname zu kurz').max(100),
      phone: z.string().min(10, 'Telefonnummer zu kurz'),
      accepted_terms: z.boolean().refine(val => val === true, 'AGB müssen akzeptiert werden')
    })
  }),

  socialLogin: z.object({
    body: z.object({
      id_token: z.string().optional(),       // Google
      identityToken: z.string().optional(), // Apple
      device_id: z.string().min(1, 'device_id fehlt'),
      first_name: z.string().nullable().optional(), 
      fcm_token: z.string().nullable().optional() 
    }).refine(data => data.id_token || data.identityToken, {
      message: "Entweder id_token oder identityToken muss vorhanden sein",
      path: ["identityToken"]
    })
  }),

  updateName: z.object({
    body: z.object({
      first_name: z.string().trim().min(2, 'Der Name muss mindestens 2 Zeichen lang sein.').max(100)
    })
  }),

  updateLanguage: z.object({
    body: z.object({
      language: z.string().min(2).max(10).regex(/^[a-zA-Z\-_]+$/, "Ungültiges Format") 
    })
  }),

  // ───────────────────────────────────────────────────────────
  // 2. STANDORT & SICHERHEIT
  // ───────────────────────────────────────────────────────────
  locationUpdate: z.object({
    body: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().nonnegative().optional(),
      altitude: z.number().optional(),
      speed: z.number().nonnegative().optional()
    })
  }),

  // ───────────────────────────────────────────────────────────
  // 3. BUDDY-SYSTEM & EXTERNE KONTAKTE
  // ───────────────────────────────────────────────────────────
  addConnection: z.object({
    body: z.object({
      phone: z.string().min(10, 'Gültige Telefonnummer erforderlich'),
      is_emergency_contact: z.boolean().default(true)
    })
  }),

  addExternalContact: z.object({
    body: z.object({
      name: z.string().trim().min(2, 'Name ist zu kurz'),
      email: z.string().email().optional().or(z.literal('')),
      phone: z.string().min(10).optional().or(z.literal('')),
      is_emergency_contact: z.boolean().default(true)
    }).refine(data => data.email || data.phone, {
      message: "Geben Sie entweder eine E-Mail oder eine Telefonnummer an",
      path: ["email"]
    })
  }),

  // ───────────────────────────────────────────────────────────
  // 4. GRUPPEN-SYSTEM
  // ───────────────────────────────────────────────────────────
  createGroup: z.object({
    body: z.object({
      name: z.string().trim().min(3, 'Minimum 3 Zeichen').max(100),
      tag: z.string().max(50).nullable().optional(),
      checkin_interval_minutes: z.number().int().min(5).max(10080).default(60)
    })
  }),

  joinGroup: z.object({
    body: z.object({
      invite_code: z.string().length(10, 'Code muss 10 Zeichen lang sein')
    })
  }),

  // Standard-Parameter für Routen wie GET /groups/:id oder DELETE /groups/:id
  groupIdParam: z.object({
    params: z.object({
      id: uuidSchema
    })
  }),

  // Für Einstellungen (Name, Intervall) einer Gruppe
  updateGroup: z.object({
    params: z.object({
      id: uuidSchema
    }),
    body: z.object({
      name: z.string().trim().min(3).max(100).optional(),
      tag: z.string().max(50).optional().nullable(),
      checkin_interval_minutes: z.number().int().min(5).max(10080).optional(),
      is_active: z.boolean().optional()
    }).refine(data => Object.keys(data).length > 0, {
      message: "Keine Daten zum Aktualisieren übergeben"
    })
  }),

  // Für Aktionen mit zwei IDs (z.B. Transfer oder Rollen-Updates)
  groupMemberParams: z.object({
    params: z.object({
      id: uuidSchema,     // Gruppen-ID
      userId: uuidSchema  // Ziel-User-ID
    })
  }),

  groupCheckin: z.object({
    body: z.object({
      group_id: uuidSchema 
    })
  }),

  // ───────────────────────────────────────────────────────────
  // 5. SYSTEM & FEEDBACK
  // ───────────────────────────────────────────────────────────
  feedback: z.object({
    body: z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().max(1000).optional().nullable(),
      app_version: z.string().optional().nullable()
    })
  }),

  checkinConfig: z.object({
    body: z.object({
      checkin_interval_minutes: z.number().int().min(10).optional(),
      grace_period_minutes: z.number().int().min(5).optional()
    }).refine(data => data.checkin_interval_minutes !== undefined || data.grace_period_minutes !== undefined, {
      message: "Es muss mindestens ein Wert übergeben werden."
    })
  }),
};

module.exports = schemas;