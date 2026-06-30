const jwt = require('jsonwebtoken');

async function verifyJWT(req, res, next) {
  const auth = req.headers['authorization'] || '';
  
  if (!/^bearer\s+/i.test(auth)) {
    return res.status(401).json({ error: 'NO_TOKEN_PROVIDED' });
  }

  const token = auth.replace(/^bearer\s+/i, '');

  try {
    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: process.env.JWT_ISSUER || 'imsafetoday.com', // Korrigiert auf deine neue Domain
      audience: 'mobile-app',
    });

    // Fail-Safe: Wenn keine ID vorhanden, Token ablehnen
    if (!decoded.id) {
      throw new Error('TOKEN_ID_MISSING');
    }

    req.user = { 
      id: decoded.id, 
      email: decoded.email, 
      role: decoded.role // Kein Default 'customer', außer es ist absolut gewollt
    };

    next();
  } catch (err) {
    // Zentralisiertes Logging über deine logger.js wäre hier besser
    const now = new Date().toISOString();
    
    // Nur im Development ausführlich loggen
    if (process.env.NODE_ENV !== 'production') {
      console.warn(`[JWT AUTH FAIL] ${now} | Reason: ${err.message}`);
    }

    if (err.name === 'TokenExpiredError') {
      console.error("JWT Fehler erkannt:", err.message); // Zeigt uns "Token expired" etc.
      return res.status(401).json({ error: 'TOKEN_EXPIRED' });
    }
    
    // 403 bei Invalid, um dem Client zu sagen: "Dein Token ist Schrott, schick mich nicht nochmal"
    return res.status(403).json({ error: 'TOKEN_INVALID' });
  }
}

module.exports = verifyJWT;