// --------------------------------------------------
// 0) Performance Optimization (Undici Keep-Alive)
// --------------------------------------------------
const { setGlobalDispatcher, Agent } = require('undici');

setGlobalDispatcher(new Agent({
  keepAliveTimeout: 30000,    
  keepAliveMaxTimeout: 60000,
  connections: 128,           
  pipelining: 1
}));

console.log('🚀 Performance: Globaler HTTP-Agent optimiert (Keep-Alive aktiv)');

// --------------------------------------------------
// Basis Module
// --------------------------------------------------
const express = require('express');
const dotenv = require('dotenv');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const compression = require('compression');
const admin = require('firebase-admin');

// Firebase Key Pfad anpassen (Stelle sicher, dass die Datei existiert!)
//const serviceAccount = require("./config/firebase-key.json");

dotenv.config();

// Firebase Initialisierung
// admin.initializeApp({
//   credential: admin.credential.cert(serviceAccount)
// });

console.log("🔥 Firebase Admin SDK initialisiert");

// --------------------------------------------------
// Eigene Module (Pfade angepasst an deine neue Struktur)
// --------------------------------------------------
const logger = require('./logger'); 
const verifyJWT = require('./middleware/auth'); 
const userRoutes = require('./routes/user'); 
const interactionRoutes = require('./routes/interactions');
const userSettingsRoutes = require('./routes/user_settings');
const groupRoutes = require('./routes/groups');
const groupMemberRoutes = require('./routes/groupMembers');

// --------------------------------------------------
// 1) Haupt-App Setup
// --------------------------------------------------
const app = express();
const PORT = 3020; // Dein definierter Port für StayAlive

// Wichtig für Nginx (Trust Proxy für Cloudflare/Nginx IPs)
app.set('trust proxy', 1);

app.use(express.json()); 
app.use(express.urlencoded({ extended: true }));

// --------------------------------------------------
// 2) Logging System (Performance Tracking)
// --------------------------------------------------
app.use((req, res, next) => {
  const started = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    const logData = {
      event: 'http_request',
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: durationMs.toFixed(2),
      userId: req.user?.id || null, 
      ip: req.ip, 
      userAgent: req.headers['user-agent'] || 'unknown',
    };

    if (res.statusCode >= 500) {
      logger.logger.error(logData);
    } else if (res.statusCode >= 400) {
      logger.logger.warn(logData);
    } else if (durationMs > 500) {
      logger.logger.info({ ...logData, slow: true });
    }
  });

  next();
});

// --------------------------------------------------
// 3) Sicherheit & Performance
// --------------------------------------------------
app.use(helmet());
app.use(cors()); 
app.use(compression({ level: 6, threshold: 1024 }));

// --------------------------------------------------
// 4) Globaler Rate Limiter (Schutz vor Brute-Force/DDoS)
// --------------------------------------------------
const globalLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, 
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.headers['x-forwarded-for'] || req.socket.remoteAddress,
  message: { error: 'TOO_MANY_REQUESTS' },
});

app.use(globalLimiter);

// --------------------------------------------------
// 5) Routen & Authentifizierung
// --------------------------------------------------

/** * FEHLERBEHEBUNG: 
 * Wir nutzen hier '/api/user', damit es zum Flutter-Standard passt.
 * Diese Route muss VOR verifyJWT kommen, damit Login ohne Token klappt.
 */
// NEU
app.use('/auth', userRoutes);

// Test-Route
app.get('/ping', (req, res) => {
    res.json({ status: "alive", message: "StayAlive API ist bereit." });
});

// --- JWT TÜRSTEHER AKTIVIEREN ---
// Ab hier brauchen alle Routen ein gültiges Token
app.use(verifyJWT);



// --- GESCHÜTZTE ROUTEN ---
// Diese Route greift jetzt automatisch auf die verifyJWT Middleware zu
app.use('/interactions', interactionRoutes); 
app.use('/usersettings', userSettingsRoutes);
app.use('/groups', groupRoutes);
app.use('/groups', groupMemberRoutes);

// --------------------------------------------------
// 6) Server Start & Error Handling
// --------------------------------------------------
app.listen(PORT, () => {
  console.log(`🚀 StayAlive Server läuft auf Port ${PORT}`);
});

// Globaler Error Handler
app.use((err, req, res, next) => {
  logger.logger.error({
      event: 'uncaught_error',
      message: err.message, 
      stack: err.stack,
      method: req.method,
      url: req.originalUrl
  });
  res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
});