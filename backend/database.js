const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'irrigation.db');
let db;

// Initialize database connection and create tables
function initializeDatabase() {
  return new Promise((resolve, reject) => {
    db = new sqlite3.Database(dbPath, (err) => {
      if (err) {
        console.error('Error opening database:', err);
        reject(err);
        return;
      }
      
      console.log('Connected to SQLite database:', dbPath);
      
      // Create tables
      createTables()
        .then(() => {
          console.log('Database tables initialized successfully');
          resolve();
        })
        .catch(reject);
    });
  });
}

// Create all required tables
function createTables() {
  return new Promise((resolve, reject) => {
    const tables = [
      // Devices table
      `CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT,
        last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
        wifi_signal INTEGER,
        status TEXT DEFAULT 'offline',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`,
      
      // Sensor data table
      `CREATE TABLE IF NOT EXISTS sensor_data (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        temperature REAL,
        humidity REAL,
        soil_moisture INTEGER,
        irrigation_mode TEXT,
        valve_state TEXT,
        water_level INTEGER,
        water_level_text TEXT,
        alert_message TEXT,
        wifi_signal INTEGER,
        uptime INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (device_id) REFERENCES devices (device_id)
      )`,
      
      // Commands table
      `CREATE TABLE IF NOT EXISTS commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        command_id TEXT UNIQUE,
        command_type TEXT NOT NULL,
        command_data TEXT,
        status TEXT DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        executed_at DATETIME,
        FOREIGN KEY (device_id) REFERENCES devices (device_id)
      )`,
      
      // Alerts table
      `CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        alert_type TEXT NOT NULL,
        message TEXT NOT NULL,
        severity TEXT DEFAULT 'info',
        acknowledged BOOLEAN DEFAULT FALSE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (device_id) REFERENCES devices (device_id)
      )`,
      
      // Settings table
      `CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        setting_name TEXT NOT NULL,
        setting_value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (device_id) REFERENCES devices (device_id),
        UNIQUE(device_id, setting_name)
      )`
    ];
    
    let completedTables = 0;
    const totalTables = tables.length;
    
    tables.forEach((tableSQL, index) => {
      db.run(tableSQL, (err) => {
        if (err) {
          console.error(`Error creating table ${index}:`, err);
          reject(err);
          return;
        }
        
        completedTables++;
        if (completedTables === totalTables) {
          // Create indexes for better performance
          createIndexes()
            .then(resolve)
            .catch(reject);
        }
      });
    });
  });
}

// Create database indexes
function createIndexes() {
  return new Promise((resolve, reject) => {
    const indexes = [
      'CREATE INDEX IF NOT EXISTS idx_sensor_data_device_timestamp ON sensor_data(device_id, timestamp)',
      'CREATE INDEX IF NOT EXISTS idx_sensor_data_timestamp ON sensor_data(timestamp)',
      'CREATE INDEX IF NOT EXISTS idx_commands_device_status ON commands(device_id, status)',
      'CREATE INDEX IF NOT EXISTS idx_alerts_device_acknowledged ON alerts(device_id, acknowledged)'
    ];
    
    let completedIndexes = 0;
    const totalIndexes = indexes.length;
    
    indexes.forEach((indexSQL) => {
      db.run(indexSQL, (err) => {
        if (err) {
          console.error('Error creating index:', err);
          reject(err);
          return;
        }
        
        completedIndexes++;
        if (completedIndexes === totalIndexes) {
          resolve();
        }
      });
    });
  });
}

// Insert or update device information
function upsertDevice(deviceData) {
  return new Promise((resolve, reject) => {
    const { deviceId, deviceName, wifiSignal, status } = deviceData;
    
    const sql = `INSERT OR REPLACE INTO devices 
                (device_id, device_name, wifi_signal, status, last_seen, updated_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`;
    
    db.run(sql, [deviceId, deviceName || deviceId, wifiSignal, status || 'online'], function(err) {
      if (err) {
        console.error('Error upserting device:', err);
        reject(err);
        return;
      }
      resolve(this.lastID);
    });
  });
}

// Insert sensor data
function insertSensorData(sensorData) {
  return new Promise((resolve, reject) => {
    const {
      deviceId,
      timestamp,
      temperature,
      humidity,
      soilMoisture,
      irrigationMode,
      valveState,
      waterLevel,
      waterLevelText,
      alertMessage,
      wifiSignal,
      uptime
    } = sensorData;
    
    // First, upsert device
    upsertDevice({
      deviceId: deviceId,
      wifiSignal: wifiSignal,
      status: 'online'
    }).then(() => {
      // Then insert sensor data
      const sql = `INSERT INTO sensor_data 
                  (device_id, timestamp, temperature, humidity, soil_moisture, 
                   irrigation_mode, valve_state, water_level, water_level_text, 
                   alert_message, wifi_signal, uptime)
                  VALUES (?, datetime(?, 'unixepoch', 'localtime'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      
      const timestampSeconds = timestamp ? Math.floor(timestamp / 1000) : Math.floor(Date.now() / 1000);
      
      db.run(sql, [
        deviceId,
        timestampSeconds,
        temperature,
        humidity,
        soilMoisture,
        irrigationMode,
        valveState,
        waterLevel,
        waterLevelText,
        alertMessage,
        wifiSignal,
        uptime
      ], function(err) {
        if (err) {
          console.error('Error inserting sensor data:', err);
          reject(err);
          return;
        }
        
        console.log(`Sensor data inserted for device ${deviceId}, row ID: ${this.lastID}`);
        resolve(this.lastID);
      });
    }).catch(reject);
  });
}

// Get historical sensor data
function getHistoricalData(options = {}) {
  return new Promise((resolve, reject) => {
    const { deviceId, startDate, endDate, limit = 100, offset = 0 } = options;
    
    let sql = `SELECT 
                  id,
                  device_id,
                  datetime(timestamp) as timestamp,
                  temperature,
                  humidity,
                  soil_moisture,
                  irrigation_mode,
                  valve_state,
                  water_level,
                  water_level_text,
                  alert_message,
                  wifi_signal,
                  uptime,
                  datetime(created_at) as created_at
               FROM sensor_data 
               WHERE 1=1`;
    
    const params = [];
    
    if (deviceId) {
      sql += ' AND device_id = ?';
      params.push(deviceId);
    }
    
    if (startDate) {
      sql += ' AND timestamp >= ?';
      params.push(startDate);
    }
    
    if (endDate) {
      sql += ' AND timestamp <= ?';
      params.push(endDate);
    }
    
    sql += ' ORDER BY timestamp DESC';
    
    if (limit) {
      sql += ' LIMIT ?';
      params.push(limit);
    }
    
    if (offset) {
      sql += ' OFFSET ?';
      params.push(offset);
    }
    
    db.all(sql, params, (err, rows) => {
      if (err) {
        console.error('Error fetching historical data:', err);
        reject(err);
        return;
      }
      
      resolve(rows || []);
    });
  });
}

// Insert command
function insertCommand(deviceId, commandType, status = 'pending', commandData = null) {
  return new Promise((resolve, reject) => {
    const commandId = Date.now().toString() + '_' + Math.random().toString(36).substr(2, 9);
    
    const sql = `INSERT INTO commands 
                (device_id, command_id, command_type, command_data, status)
                VALUES (?, ?, ?, ?, ?)`;
    
    db.run(sql, [deviceId, commandId, commandType, commandData, status], function(err) {
      if (err) {
        console.error('Error inserting command:', err);
        reject(err);
        return;
      }
      
      console.log(`Command inserted: ${commandType} for device ${deviceId}`);
      resolve({ id: this.lastID, commandId: commandId });
    });
  });
}

// Update command status
function updateCommand(deviceId, commandId, status) {
  return new Promise((resolve, reject) => {
    const sql = `UPDATE commands 
                SET status = ?, executed_at = CURRENT_TIMESTAMP 
                WHERE device_id = ? AND command_id = ?`;
    
    db.run(sql, [status, deviceId, commandId], function(err) {
      if (err) {
        console.error('Error updating command:', err);
        reject(err);
        return;
      }
      
      console.log(`Command ${commandId} updated to status: ${status}`);
      resolve(this.changes);
    });
  });
}

// Get recent commands
function getRecentCommands(deviceId, limit = 10) {
  return new Promise((resolve, reject) => {
    let sql = `SELECT 
                  id,
                  device_id,
                  command_id,
                  command_type,
                  command_data,
                  status,
                  datetime(created_at) as created_at,
                  datetime(executed_at) as executed_at
               FROM commands`;
    
    const params = [];
    
    if (deviceId) {
      sql += ' WHERE device_id = ?';
      params.push(deviceId);
    }
    
    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit);
    
    db.all(sql, params, (err, rows) => {
      if (err) {
        console.error('Error fetching recent commands:', err);
        reject(err);
        return;
      }
      
      resolve(rows || []);
    });
  });
}

// Insert alert
function insertAlert(deviceId, alertType, message, severity = 'info') {
  return new Promise((resolve, reject) => {
    const sql = `INSERT INTO alerts 
                (device_id, alert_type, message, severity)
                VALUES (?, ?, ?, ?)`;
    
    db.run(sql, [deviceId, alertType, message, severity], function(err) {
      if (err) {
        console.error('Error inserting alert:', err);
        reject(err);
        return;
      }
      
      console.log(`Alert inserted for device ${deviceId}: ${message}`);
      resolve(this.lastID);
    });
  });
}

// Get alerts
function getAlerts(deviceId, acknowledged = null, limit = 50) {
  return new Promise((resolve, reject) => {
    let sql = `SELECT 
                  id,
                  device_id,
                  alert_type,
                  message,
                  severity,
                  acknowledged,
                  datetime(created_at) as created_at
               FROM alerts`;
    
    const params = [];
    const conditions = [];
    
    if (deviceId) {
      conditions.push('device_id = ?');
      params.push(deviceId);
    }
    
    if (acknowledged !== null) {
      conditions.push('acknowledged = ?');
      params.push(acknowledged);
    }
    
    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    
    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit);
    
    db.all(sql, params, (err, rows) => {
      if (err) {
        console.error('Error fetching alerts:', err);
        reject(err);
        return;
      }
      
      resolve(rows || []);
    });
  });
}

// Acknowledge alert
function acknowledgeAlert(alertId) {
  return new Promise((resolve, reject) => {
    const sql = `UPDATE alerts SET acknowledged = TRUE WHERE id = ?`;
    
    db.run(sql, [alertId], function(err) {
      if (err) {
        console.error('Error acknowledging alert:', err);
        reject(err);
        return;
      }
      
      resolve(this.changes);
    });
  });
}

// Get/Set device settings
function getDeviceSettings(deviceId) {
  return new Promise((resolve, reject) => {
    const sql = `SELECT setting_name, setting_value, datetime(updated_at) as updated_at
                FROM settings WHERE device_id = ?`;
    
    db.all(sql, [deviceId], (err, rows) => {
      if (err) {
        console.error('Error fetching device settings:', err);
        reject(err);
        return;
      }
      
      // Convert to object
      const settings = {};
      rows.forEach(row => {
        settings[row.setting_name] = {
          value: row.setting_value,
          updated_at: row.updated_at
        };
      });
      
      resolve(settings);
    });
  });
}

function setDeviceSetting(deviceId, settingName, settingValue) {
  return new Promise((resolve, reject) => {
    const sql = `INSERT OR REPLACE INTO settings 
                (device_id, setting_name, setting_value, updated_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)`;
    
    db.run(sql, [deviceId, settingName, settingValue], function(err) {
      if (err) {
        console.error('Error setting device setting:', err);
        reject(err);
        return;
      }
      
      resolve(this.lastID);
    });
  });
}

// Get all devices
function getAllDevices() {
  return new Promise((resolve, reject) => {
    const sql = `SELECT 
                  device_id,
                  device_name,
                  datetime(last_seen) as last_seen,
                  wifi_signal,
                  status,
                  datetime(created_at) as created_at
                FROM devices 
                ORDER BY last_seen DESC`;
    
    db.all(sql, [], (err, rows) => {
      if (err) {
        console.error('Error fetching all devices:', err);
        reject(err);
        return;
      }
      
      resolve(rows || []);
    });
  });
}

// Get device statistics
function getDeviceStats(deviceId, hours = 24) {
  return new Promise((resolve, reject) => {
    const sql = `SELECT 
                  COUNT(*) as total_readings,
                  AVG(temperature) as avg_temperature,
                  AVG(humidity) as avg_humidity,
                  AVG(soil_moisture) as avg_soil_moisture,
                  MIN(temperature) as min_temperature,
                  MAX(temperature) as max_temperature,
                  MIN(humidity) as min_humidity,
                  MAX(humidity) as max_humidity,
                  MIN(soil_moisture) as min_soil_moisture,
                  MAX(soil_moisture) as max_soil_moisture
                FROM sensor_data 
                WHERE device_id = ? 
                AND timestamp >= datetime('now', '-${hours} hours')`;
    
    db.get(sql, [deviceId], (err, row) => {
      if (err) {
        console.error('Error fetching device stats:', err);
        reject(err);
        return;
      }
      
      resolve(row || {});
    });
  });
}

// Clean old data (for maintenance)
function cleanOldData(daysToKeep = 30) {
  return new Promise((resolve, reject) => {
    const sql = `DELETE FROM sensor_data 
                WHERE timestamp < datetime('now', '-${daysToKeep} days')`;
    
    db.run(sql, [], function(err) {
      if (err) {
        console.error('Error cleaning old data:', err);
        reject(err);
        return;
      }
      
      console.log(`Cleaned ${this.changes} old sensor data records`);
      resolve(this.changes);
    });
  });
}

// Close database connection
function closeDatabase() {
  return new Promise((resolve, reject) => {
    if (db) {
      db.close((err) => {
        if (err) {
          console.error('Error closing database:', err);
          reject(err);
          return;
        }
        console.log('Database connection closed');
        resolve();
      });
    } else {
      resolve();
    }
  });
}

// Export all functions
module.exports = {
  initializeDatabase,
  insertSensorData,
  getHistoricalData,
  insertCommand,
  updateCommand,
  getRecentCommands,
  insertAlert,
  getAlerts,
  acknowledgeAlert,
  getDeviceSettings,
  setDeviceSetting,
  getAllDevices,
  getDeviceStats,
  cleanOldData,
  closeDatabase
};