const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs'); 
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

if (!process.env.MONGO_URI) {
  console.error('MONGO_URI is missing from backend/.env');
  process.exit(1);
}

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is missing from backend/.env');
  process.exit(1);
}

const app = express();
app.use(express.json());
app.use(cors());


const userSchema = new mongoose.Schema({
  aadhaarNumber: { type: String, required: true, unique: true },
  dob: { type: String, required: true }
});

// Hash the DOB before saving (Treating DOB as the password)
userSchema.pre('save', async function () {
  if (!this.isModified('dob')) return;
  this.dob = await bcrypt.hash(this.dob, 10);
});

const User = mongoose.model('User', userSchema);

app.post('/register', async (req, res) => {
  try {
    const { aadhaarNumber, dob } = req.body || {};

    if (typeof aadhaarNumber !== 'string' || !/^\d{12}$/.test(aadhaarNumber)) {
      return res.status(400).json({ error: 'Aadhaar must be exactly 12 digits' });
    }

    if (typeof dob !== 'string' || !dob.trim()) {
      return res.status(400).json({ error: 'Date of birth is required' });
    }

    const existingUser = await User.findOne({ aadhaarNumber });
    if (existingUser) return res.status(400).json({ error: 'Aadhaar number already registered' });

    const user = new User({ aadhaarNumber, dob: dob.trim() });
    await user.save();
    res.status(201).json({ message: 'Registration successful' });
  } catch (err) {
    console.error("REGISTRATION ERROR:", err); 
    res.status(500).json({ error: 'Server error during registration.' });
  }
});

app.post('/login', async (req, res) => {
  try {
    const { aadhaarNumber, dob } = req.body || {};
    if (typeof aadhaarNumber !== 'string' || typeof dob !== 'string' || !aadhaarNumber.trim() || !dob.trim()) {
      return res.status(400).json({ error: 'Aadhaar number and date of birth are required' });
    }

    const user = await User.findOne({ aadhaarNumber });

    if (!user) return res.status(400).json({ error: 'Invalid credentials' });

    const isMatch = await bcrypt.compare(dob.trim(), user.dob);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
    
    res.json({ token, redirectUrl: '/metamask.html' }); 
  } catch (err) {
    console.error("LOGIN ERROR:", err); 
    res.status(500).json({ error: 'Server error during login.' });
  }
});

const PORT = process.env.PORT || 3000;

app.get('/health', (req, res) => {
  const databaseReady = mongoose.connection.readyState === 1;
  res.status(databaseReady ? 200 : 503).json({ status: databaseReady ? 'ok' : 'database-unavailable' });
});

async function startServer() {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('MongoDB connected');
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  } catch (err) {
    console.error('MongoDB Connection Error:', err.message);
    process.exitCode = 1;
  }
}

startServer();