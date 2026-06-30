const mysql = require('mysql2/promise');
require('dotenv').config();

/* ------------------------- Pool-Konfiguration ------------------------- */
// Master: Für alle INSERT, UPDATE, DELETE und SELECT FOR UPDATE
const masterPool = mysql.createPool({
  host              : process.env.MASTER_DB_HOST || '127.0.0.1',
  user              : process.env.DB_USER,
  password          : process.env.DB_PASSWORD,
  database          : process.env.DB_NAME || 'stayalive',
  waitForConnections: true,
  connectionLimit   : 100,      
  queueLimit        : 0,
});

// Slave: Nur für reine Lesezugriffe (z.B. Profile anzeigen, Buddy-Liste laden)
const slavePool = mysql.createPool({
  host              : process.env.SLAVE_DB_HOST || '127.0.0.1',
  user              : process.env.DB_USER,
  password          : process.env.DB_PASSWORD,
  database          : process.env.DB_NAME || 'stayalive',
  waitForConnections: true,
  connectionLimit   : 200,    
  queueLimit        : 0,
});

/* ---------------------------- Hilfs-Funktionen ------------------------ */

/** * query helper für einfache Abfragen ohne Transaktion
 * @param {string} sql 
 * @param {Array} params 
 * @param {boolean} isWrite - Falls true, wird der Master genutzt
 */
async function query(sql, params = [], isWrite = false) {
  const pool = isWrite ? masterPool : slavePool;
  const [rows] = await pool.query(sql, params);        
  return rows;
}

/**
 * Holt eine Connection für Transaktionen (z.B. Login, SOS-Alarm)
 * WICHTIG: Für Transaktionen (beginTransaction) immer isWrite = true nutzen!
 */
async function getConnection(isWrite = true) {
  const pool = isWrite ? masterPool : slavePool;
  return await pool.getConnection();
}

async function closePools() {
  await Promise.all([masterPool.end(), slavePool.end()]);
}

module.exports = {
  query,
  getConnection, // Ich habe es auf getConnection umbenannt, passend zum Standard
  closePools,   
};