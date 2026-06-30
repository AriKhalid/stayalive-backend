const winston = require('winston');
require('winston-daily-rotate-file');

// Hilfsfunktion zum Maskieren sensibler Daten (Datenschutz/DSGVO)
const maskFormat = winston.format((info) => {
  if (info.message && typeof info.message === 'object') {
    if (info.message.email) info.message.email = '***@***.com';
    if (info.message.password) info.message.password = '********';
  }
  return info;
});

const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  format: winston.format.combine(
    maskFormat(),
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    // 1. Fehler-Logs: Alles was schiefgeht (Daily Rotate)
    new winston.transports.DailyRotateFile({
      filename: 'logs/error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      level: 'error',
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '30d' // Löscht Logs automatisch nach 30 Tagen
    }),
    // 2. Kombinierte Logs: Alles für die Analyse
    new winston.transports.DailyRotateFile({
      filename: 'logs/combined-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '14d'
    })
  ]
});

// 3. Im Entwicklungsmodus auch in die Konsole schreiben
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.Console({
    format: winston.format.combine(
      winston.format.colorize(),
      winston.format.simple()
    )
  }));
}

module.exports = { logger };