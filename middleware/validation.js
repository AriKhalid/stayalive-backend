const { z } = require('zod');

const validate = (schema) => (req, res, next) => {
  // CRITICAL FIX: Prüfen ob das Schema überhaupt existiert
  if (!schema) {
    console.error("❌ ERROR: Der Validator hat kein Schema erhalten! (schema is undefined)");
    return res.status(500).json({ 
      error: 'INTERNAL_SERVER_ERROR', 
      details: 'Schema for this route is missing or undefined' 
    });
  }

  try {
    schema.parse({
      body: req.body,
      query: req.query,
      params: req.params,
    });
    next();
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: 'VALIDATION_FAILED',
        details: error.issues.map(issue => ({
          path: issue.path.join('.'),
          message: issue.message
        }))
      });
    }
    console.error("Systemfehler während der Validierung:", error);
    return res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
  }
};

module.exports = validate;