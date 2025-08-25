const express = require('express');
const cors = require('cors');
const http = require('http');
const socketIo = require('socket.io');
const bodyParser = require('body-parser');
const moment = require('moment');
const { initializeDatabase, insertSensorData, getHistoricalData, insertCommand, updateCommand } = require('./database');
const irrigationRoutes = require('./routes/irrigation');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"]
  }
});

const PORT = 3000;

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Initialize database
initializeDatabase();

// Store connected devices and their last data
const connectedDevices = new Map();
const pendingCommands = new Map();

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    server: 'Smart Irrigation System',
    version: '1.0.0'
  });
});

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('Web client connected:', socket.id);
  
  // Send current device data to new client
  socket.emit('devices', Array.from(connectedDevices.values()));
  
  socket.on('disconnect', () => {
    console.log('Web client disconnected:', socket.id);
  });
  
  // Handle control commands from web interface
  socket.on('control_command', async (data) => {
    console.log('Control command received:', data);
    
    const { deviceId, command, commandId } = data;
    
    // Store command in pending commands
    pendingCommands.set(deviceId, {
      command: command,
      commandId: commandId || Date.now().toString(),
      timestamp: Date.now(),
      status: 'pending'
    });
    
    // Store command in database
    await insertCommand(deviceId, command, 'pending');
    
    console.log(`Command queued for device ${deviceId}: ${command}`);
    
    // Acknowledge to web client
    socket.emit('command_queued', {
      deviceId: deviceId,
      command: command,
      commandId: commandId,
      status: 'queued'
    });
  });
});

// ESP8266 Data Reception Endpoint
app.post('/api/irrigation/data', async (req, res) => {
  try {
    console.log('=== Data received from ESP8266 ===');
    console.log('Headers:', req.headers);
    console.log('Body:', JSON.stringify(req.body, null, 2));
    
    const { deviceId, timestamp, data } = req.body;
    
    if (!deviceId || !data) {
      console.log('Missing required fields: deviceId or data');
      return res.status(400).json({ 
        error: 'Missing required fields: deviceId, data' 
      });
    }
    
    // Extract sensor data
    const sensorData = {
      deviceId: deviceId,
      timestamp: timestamp || Date.now(),
      temperature: parseFloat(data.temperature) || 0,
      humidity: parseFloat(data.humidity) || 0,
      soilMoisture: parseInt(data.soilMoisture) || 0,
      irrigationMode: data.irrigationMode || 'AUTO',
      valveState: data.valveState || 'CLOSED',
      waterLevel: parseInt(data.waterLevel) || 0,
      waterLevelText: data.waterLevelText || 'Unknown',
      alertMessage: data.alertMessage || '',
      wifiSignal: parseInt(data.wifiSignal) || 0,
      uptime: parseInt(data.uptime) || 0
    };
    
    console.log('Processed sensor data:', sensorData);
    
    // Store in database
    await insertSensorData(sensorData);
    
    // Update device status
    const deviceStatus = {
      ...sensorData,
      lastSeen: new Date().toISOString(),
      status: 'online'
    };
    
    connectedDevices.set(deviceId, deviceStatus);
    
    // Broadcast to all connected web clients
    io.emit('sensor_data', deviceStatus);
    
    console.log(`Data from device ${deviceId} processed and broadcasted`);
    
    res.json({ 
      status: 'success', 
      message: 'Data received and processed',
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('Error processing sensor data:', error);
    res.status(500).json({ 
      error: 'Internal server error', 
      details: error.message 
    });
  }
});

// ESP8266 Command Check Endpoint
app.get('/api/irrigation/commands', async (req, res) => {
  try {
    const deviceId = req.query.deviceId;
    
    if (!deviceId) {
      return res.status(400).json({ error: 'Missing deviceId parameter' });
    }
    
    console.log(`Command check for device: ${deviceId}`);
    
    // Check if there's a pending command for this device
    const pendingCommand = pendingCommands.get(deviceId);
    
    if (pendingCommand) {
      console.log(`Sending command to device ${deviceId}:`, pendingCommand);
      
      // Return the command
      res.json({
        command: pendingCommand.command,
        commandId: pendingCommand.commandId,
        timestamp: pendingCommand.timestamp
      });
      
    } else {
      // No commands pending
      res.status(204).send(); // No content
    }
    
  } catch (error) {
    console.error('Error checking commands:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

// ESP8266 Command Confirmation Endpoint
app.post('/api/irrigation/confirm', async (req, res) => {
  try {
    console.log('Command confirmation received:', req.body);
    
    const { deviceId, commandId, command, status } = req.body;
    
    if (!deviceId || !commandId) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    
    // Remove from pending commands
    pendingCommands.delete(deviceId);
    
    // Update command status in database
    await updateCommand(deviceId, commandId, status || 'executed');
    
    // Notify web clients
    io.emit('command_confirmed', {
      deviceId: deviceId,
      commandId: commandId,
      command: command,
      status: status,
      timestamp: new Date().toISOString()
    });
    
    console.log(`Command ${commandId} confirmed for device ${deviceId}`);
    
    res.json({ 
      status: 'success', 
      message: 'Command confirmation received'
    });
    
  } catch (error) {
    console.error('Error processing command confirmation:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

// Historical Data Endpoint
app.get('/api/irrigation/history', async (req, res) => {
  try {
    const { deviceId, startDate, endDate, limit = 100, offset = 0 } = req.query;
    
    const data = await getHistoricalData({
      deviceId,
      startDate,
      endDate,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });
    
    res.json({
      status: 'success',
      data: data,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('Error fetching historical data:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

// Device Status Endpoint
app.get('/api/irrigation/devices', (req, res) => {
  try {
    const devices = Array.from(connectedDevices.values());
    
    res.json({
      status: 'success',
      devices: devices,
      count: devices.length,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('Error fetching devices:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

// Web Interface Control Endpoints
app.post('/api/irrigation/control/mode', (req, res) => {
  try {
    const { deviceId, mode } = req.body;
    
    if (!deviceId || !mode) {
      return res.status(400).json({ error: 'Missing deviceId or mode' });
    }
    
    const command = mode === 'AUTO' ? 'SET_AUTO' : 'SET_MANUAL';
    const commandId = Date.now().toString();
    
    // Queue command
    pendingCommands.set(deviceId, {
      command: command,
      commandId: commandId,
      timestamp: Date.now(),
      status: 'pending'
    });
    
    // Broadcast to web clients
    io.emit('command_queued', {
      deviceId: deviceId,
      command: command,
      commandId: commandId,
      status: 'queued'
    });
    
    res.json({
      status: 'success',
      message: `Mode change command queued: ${mode}`,
      commandId: commandId
    });
    
  } catch (error) {
    console.error('Error setting irrigation mode:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

app.post('/api/irrigation/control/valve', (req, res) => {
  try {
    const { deviceId, action } = req.body;
    
    if (!deviceId || !action) {
      return res.status(400).json({ error: 'Missing deviceId or action' });
    }
    
    const command = action === 'OPEN' ? 'OPEN_VALVE' : 'CLOSE_VALVE';
    const commandId = Date.now().toString();
    
    // Queue command
    pendingCommands.set(deviceId, {
      command: command,
      commandId: commandId,
      timestamp: Date.now(),
      status: 'pending'
    });
    
    // Broadcast to web clients
    io.emit('command_queued', {
      deviceId: deviceId,
      command: command,
      commandId: commandId,
      status: 'queued'
    });
    
    res.json({
      status: 'success',
      message: `Valve ${action.toLowerCase()} command queued`,
      commandId: commandId
    });
    
  } catch (error) {
    console.error('Error controlling valve:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      details: error.message 
    });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ 
    error: 'Internal server error',
    message: err.message 
  });
});

// 404 handler
app.use((req, res) => {
  console.log(`404 - Route not found: ${req.method} ${req.url}`);
  res.status(404).json({ 
    error: 'Route not found',
    method: req.method,
    url: req.url 
  });
});

// Device timeout check (mark devices offline if no data received)
setInterval(() => {
  const now = Date.now();
  const timeoutMs = 60000; // 1 minute timeout
  
  for (const [deviceId, device] of connectedDevices.entries()) {
    const lastSeen = new Date(device.lastSeen).getTime();
    if (now - lastSeen > timeoutMs && device.status === 'online') {
      device.status = 'offline';
      connectedDevices.set(deviceId, device);
      io.emit('device_offline', { deviceId, lastSeen: device.lastSeen });
      console.log(`Device ${deviceId} marked as offline`);
    }
  }
}, 30000); // Check every 30 seconds

// Start server
server.listen(PORT, '0.0.0.0', () => {
  console.log('=================================');
  console.log('Smart Irrigation System Server');
  console.log('=================================');
  console.log(`Server running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`ESP8266 data endpoint: http://localhost:${PORT}/api/irrigation/data`);
  console.log(`Web interface: http://localhost:3000`);
  console.log('=================================');
  
  // Log server IP addresses
  const os = require('os');
  const networkInterfaces = os.networkInterfaces();
  console.log('Server accessible at:');
  
  Object.keys(networkInterfaces).forEach(interfaceName => {
    networkInterfaces[interfaceName].forEach(interface => {
      if (interface.family === 'IPv4' && !interface.internal) {
        console.log(`  http://${interface.address}:${PORT}`);
      }
    });
  });
  
  console.log('=================================');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('Received SIGTERM. Shutting down gracefully...');
  server.close(() => {
    console.log('Server closed.');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('Received SIGINT. Shutting down gracefully...');
  server.close(() => {
    console.log('Server closed.');
    process.exit(0);
  });
});

module.exports = { app, server, io };