require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI;
// Accepts either variable name (Render uses DB_NAME)
const DB_NAME = process.env.MONGODB_DB_NAME || process.env.DB_NAME || 'medilink_lab_dev';

// Send an `id` field with every document (the frontend uses `id`, MongoDB uses `_id`)
mongoose.set('toJSON', { virtuals: true });

// --- MODELS ---
const UserSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  name: String,
  role: { type: String, enum: ['Admin', 'Doctor', 'Nurse', 'Staff'] },
  active: { type: Boolean, default: true }
}, { collection: 'emr_users' });

// SHARED patient list used by every subsystem.
// strict:false keeps whatever fields the other systems save.
const PatientSchema = new mongoose.Schema({}, { strict: false, collection: 'patients' });

const RecordSchema = new mongoose.Schema({
  patientId: String, date: String, diagnosis: String, treatment: String, notes: String
}, { collection: 'emr_records' });

const AppointmentSchema = new mongoose.Schema({
  patientId: String, date: String, time: String, doctor: String, reason: String, status: String
}, { collection: 'emr_appointments' });

const ServiceSchema = new mongoose.Schema({
  patientId: String, date: String, type: String, details: String, by: String
}, { collection: 'emr_services' });

const PrescriptionSchema = new mongoose.Schema({
  patientId: String, date: String, medicine: String, dosage: String, instructions: String
}, { collection: 'emr_prescriptions' });

const User = mongoose.model('User', UserSchema);
const Patient = mongoose.model('Patient', PatientSchema);
const Record = mongoose.model('Record', RecordSchema);
const Appointment = mongoose.model('Appointment', AppointmentSchema);
const Service = mongoose.model('Service', ServiceSchema);
const Prescription = mongoose.model('Prescription', PrescriptionSchema);

// --- PATIENT FORMAT CONVERSION ---
// Shared DB: firstName, middleName, lastName, birthDate, contactNo, ...
// Your frontend: name, birth, contact, blood, ...
function toFrontend(doc) {
  const o = doc.toObject ? doc.toObject() : doc;
  const fullName = [o.firstName, o.middleName, o.lastName].filter(Boolean).join(' ');
  let birth = o.birth || '';
  if (!birth && o.birthDate) {
    const d = new Date(o.birthDate);
    if (!isNaN(d)) birth = d.toISOString().slice(0, 10);
  }
  return {
    ...o,
    id: String(o._id),
    name: o.name || fullName,
    birth,
    contact: o.contact || o.contactNo || '',
    blood: o.blood || o.bloodType || o.bloodGroup || ''
  };
}

function toDb(body) {
  const data = { ...body };
  delete data._id;
  delete data.id;
  delete data.__v;

  if (data.name) {
    const parts = String(data.name).trim().split(/\s+/);
    data.firstName = parts[0] || '';
    data.lastName = parts.length > 1 ? parts[parts.length - 1] : '';
    data.middleName = parts.length > 2 ? parts.slice(1, -1).join(' ') : '';
  }
  if (data.birth) {
    const d = new Date(data.birth);
    if (!isNaN(d)) data.birthDate = d;
  }
  if (data.contact !== undefined) data.contactNo = data.contact;
  if (data.blood !== undefined) data.bloodType = data.blood;

  // remove the frontend-only names so documents match the other systems
  delete data.name;
  delete data.birth;
  delete data.contact;
  delete data.blood;
  return data;
}

// Next ID in the shared format PT-YYYY-00001
async function nextPatientId() {
  const year = new Date().getFullYear();
  const prefix = `PT-${year}-`;
  const last = await Patient.findOne({ patientId: new RegExp('^' + prefix) })
    .sort({ patientId: -1 })
    .lean();
  const n = last ? parseInt(String(last.patientId).split('-')[2], 10) + 1 : 1;
  return prefix + String(n).padStart(5, '0');
}

// --- SEED DEFAULT ACCOUNTS (only if missing) ---
async function ensureUser(username, password, name, role) {
  const exists = await User.findOne({ username });
  if (!exists) {
    await User.create({ username, password, name, role, active: true });
    console.log(`Created default user: ${username}`);
  }
}

async function seedUsers() {
  try {
    await ensureUser('admin', 'admin123', 'System Admin', 'Admin');
    await ensureUser('doctor', 'doctor123', 'Default Doctor', 'Doctor');
  } catch (error) {
    console.error('Error seeding users:', error);
  }
}

// --- API ROUTES ---
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  try {
    const user = await User.findOne({ username, password, active: true });
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    const safe = user.toObject();
    delete safe.password;
    res.json(safe);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Patients (shared collection) - must come BEFORE the generic /api/:table routes
app.get('/api/patients', async (req, res) => {
  try {
    const data = await Patient.find().sort({ _id: -1 }).lean();
    res.json(data.map(toFrontend));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/patients', async (req, res) => {
  try {
    const data = toDb(req.body);
    if (!data.patientId) data.patientId = await nextPatientId();
    const created = await Patient.create(data);
    res.status(201).json(toFrontend(created));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/patients/:id', async (req, res) => {
  try {
    const data = toDb(req.body);
    const updated = await Patient.findByIdAndUpdate(req.params.id, { $set: data }, { new: true });
    if (!updated) return res.status(404).json({ error: 'Patient not found' });
    res.json(toFrontend(updated));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/patients/:id', async (req, res) => {
  try {
    await Patient.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

function getModel(table) {
  const models = {
    users: User,
    records: Record,
    appointments: Appointment,
    services: Service,
    prescriptions: Prescription
  };
  return models[table];
}

// --- DATE RULES (server clock, Philippine time) ---
const TODAY_ONLY = ['records', 'services', 'prescriptions'];
function dateError(table, date) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  if (TODAY_ONLY.includes(table) && date !== today) return `Date must be today (${today}).`;
  if (table === 'appointments' && !(date >= today)) return `Date cannot be in the past (today is ${today}).`;
  return null;
}

app.get('/api/:table', async (req, res) => {
  try {
    const model = getModel(req.params.table);
    if (!model) return res.status(404).json({ error: 'Table not found' });
    const data = await model.find();
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/:table', async (req, res) => {
  try {
    const model = getModel(req.params.table);
    if (!model) return res.status(404).json({ error: 'Table not found' });
    const invalid = dateError(req.params.table, req.body.date);
    if (invalid) return res.status(400).json({ error: invalid });
    const newItem = new model(req.body);
    await newItem.save();
    res.status(201).json(newItem);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/:table/:id', async (req, res) => {
  try {
    const model = getModel(req.params.table);
    if (!model) return res.status(404).json({ error: 'Table not found' });
    // An old entry can keep its original date; only a changed date is checked
    if (req.body.date !== undefined) {
      const current = await model.findById(req.params.id);
      if (current && current.get('date') !== req.body.date) {
        const invalid = dateError(req.params.table, req.body.date);
        if (invalid) return res.status(400).json({ error: invalid });
      }
    }
    const updated = await model.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/:table/:id', async (req, res) => {
  try {
    const model = getModel(req.params.table);
    if (!model) return res.status(404).json({ error: 'Table not found' });
    await model.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- SERVE FRONTEND ---
const distPath = path.join(__dirname, '../dist');

console.log(`Looking for React build at: ${distPath}`);

app.use(express.static(distPath));

app.get('/{*splat}', (req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

// --- START SERVER & CONNECT DB ---
if (!MONGODB_URI) {
  console.error('MONGODB_URI is not set. Add it in Render > Environment (or in .env locally).');
  process.exit(1);
}

mongoose.connect(MONGODB_URI, { dbName: DB_NAME })
  .then(() => {
    console.log(`Connected to MongoDB database: ${DB_NAME}`);

    seedUsers();

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`EMR Backend is running on port ${PORT}`);
    });
  })
  .catch(err => {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  });
