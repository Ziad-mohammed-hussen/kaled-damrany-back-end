require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 5005;
let uploadsDir = path.join(__dirname, 'uploads');
try {
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
} catch (err) {
  console.warn('Failed to create local uploads directory, falling back to /tmp/uploads:', err.message);
  uploadsDir = path.join('/tmp', 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
}

const {
  User, Course, EnrollmentRequest, Review, Message, Task, Session, Quiz, Submission, LessonProgress
} = require('./models');

const app = express();
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use('/uploads', express.static(uploadsDir));

// Debug middleware
app.use((req, res, next) => {
  console.log(`${req.method} ${req.url} - Origin: ${req.headers.origin}`);
  next();
});

// Database connection middleware for Serverless environment
const connectDB = async (req, res, next) => {
  if (mongoose.connection.readyState === 1) {
    return next();
  }

  try {
    const dbUri = process.env.MONGO_URI;
    if (!dbUri && process.env.VERCEL) {
      return res.status(500).json({
        error: "MONGO_URI is not defined in the environment variables on Vercel. Please add it in your Vercel project settings."
      });
    }

    const connectionString = dbUri || 'mongodb://127.0.0.1:27017/edu_db';

    // If fully disconnected (readyState 0), trigger connect and wait
    if (mongoose.connection.readyState === 0) {
      console.log('Connecting to MongoDB via middleware...');
      await mongoose.connect(connectionString, {
        useNewUrlParser: true,
        useUnifiedTopology: true,
        serverSelectionTimeoutMS: 5000
      });
      console.log('MongoDB Connected successfully.');
      next();
    } else {
      // If state is 2 (connecting), wait for connection to open
      console.log('MongoDB is connecting, waiting for ready event...');
      await new Promise((resolve, reject) => {
        const handleOpen = () => {
          cleanup();
          resolve();
        };
        const handleError = (err) => {
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          mongoose.connection.removeListener('connected', handleOpen);
          mongoose.connection.removeListener('error', handleError);
        };
        mongoose.connection.once('connected', handleOpen);
        mongoose.connection.once('error', handleError);
      });
      next();
    }
  } catch (err) {
    console.error('Database connection error in middleware:', err.message);
    res.status(500).json({
      error: `Failed to connect to the database: ${err.message}`
    });
  }
};

// Apply connectDB middleware to all routes starting with /api
app.use('/api', connectDB);

const JWT_SECRET = process.env.JWT_SECRET || 'supersecret123';

// Email transporter
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

// Connect to MongoDB (Initial connection attempt)
const dbUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/edu_db';
mongoose.connect(dbUri, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
  serverSelectionTimeoutMS: 5000
}).then(() => console.log('MongoDB Connected'))
  .catch(err => console.error('MongoDB Initial Connection Error:', err.message));

// Middleware for auth
const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
};

// --- Cloudinary Config & Multer Setup ---
const cloudinary = require('cloudinary').v2;
const multer = require('multer');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

console.log('✅ Cloudinary Config:', cloudinary.config().cloud_name);

const storage = multer.memoryStorage();
const upload = multer({ storage });

function getPublicBaseUrl(req) {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/$/, '');
  }
  if (req) {
    return `${req.protocol}://${req.get('host')}`;
  }
  return `http://localhost:${PORT}`;
}

function saveLocalUpload(file, req) {
  const ext = path.extname(file.originalname) || '.jpg';
  const filename = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), file.buffer);
  return `${getPublicBaseUrl(req)}/uploads/${filename}`;
}

function fixUploadUrl(url, req) {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('/uploads/')) {
    return `${getPublicBaseUrl(req)}${trimmed}`;
  }

  if (trimmed.includes('/uploads/')) {
    trimmed = trimmed.replace(/https?:\/\/localhost:\d+/i, getPublicBaseUrl(req));
    const uploadPath = trimmed.substring(trimmed.indexOf('/uploads/'));
    return `${getPublicBaseUrl(req)}${uploadPath}`;
  }

  return trimmed;
}

function formatEnrollmentRequest(doc, req) {
  return {
    id: String(doc._id),
    courseId: doc.courseId,
    courseTitle: doc.courseTitle,
    studentId: doc.studentId,
    studentName: doc.studentName,
    message: (doc.message || '').trim(),
    paymentImageUrl: fixUploadUrl(doc.paymentImageUrl, req),
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  };
}

function uploadToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { resource_type: 'auto', folder: 'myweb-cit' },
      (error, result) => (error ? reject(error) : resolve(result))
    );
    uploadStream.end(buffer);
  });
}

// Upload Endpoint (Cloudinary with local fallback)
app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'لم يتم رفع أي ملف' });
  }

  try {
    const result = await uploadToCloudinary(req.file.buffer);
    const url = result.secure_url;
    return res.json({ secure_url: url, url });
  } catch (error) {
    console.warn('Cloudinary upload failed, using local storage:', error.message);
    try {
      const localUrl = saveLocalUpload(req.file, req);
      return res.json({ secure_url: localUrl, url: localUrl });
    } catch (localErr) {
      console.error('Local upload error:', localErr);
      return res.status(500).json({ error: 'فشل رفع الملف' });
    }
  }
});

// --- Course Progress and Lesson Completion Routes ---

// Complete/Uncomplete a lesson (+ score)
app.post('/api/courses/:courseId/lessons/:lessonIndex/complete', async (req, res) => {
  try {
    const { userId, completed } = req.body;
    const { courseId, lessonIndex } = req.params;
    const idx = parseInt(lessonIndex, 10);

    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    const existing = await LessonProgress.findOne({ userId, courseId, lessonIndex: idx });

    if (completed === false) {
      const progress = await LessonProgress.findOneAndUpdate(
        { userId, courseId, lessonIndex: idx },
        { completed: false },
        { upsert: true, new: true }
      );
      return res.json({ success: true, progress, pointsAwarded: 0 });
    }

    if (existing?.completed && (existing.pointsAwarded || 0) > 0) {
      return res.json({
        success: true,
        progress: existing,
        pointsAwarded: 0,
        alreadyCompleted: true
      });
    }

    let pointsAwarded = 0;
    const course = await Course.findById(courseId);
    const enrolledIds = (course?.students || []).map(String);

    const priorCompletions = await LessonProgress.countDocuments({
      courseId,
      lessonIndex: idx,
      completed: true,
      pointsAwarded: { $gt: 0 },
      userId: { $ne: userId },
      ...(enrolledIds.length ? { userId: { $in: enrolledIds } } : {})
    });

    pointsAwarded = priorCompletions === 0 ? 20 : 5;

    await User.findByIdAndUpdate(userId, { $inc: { score: pointsAwarded } });

    const progress = await LessonProgress.findOneAndUpdate(
      { userId, courseId, lessonIndex: idx },
      { completed: true, pointsAwarded },
      { upsert: true, new: true }
    );

    res.json({
      success: true,
      progress,
      pointsAwarded,
      isFirstViewer: pointsAwarded === 20
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Top 10 leaderboard (optional grade filter per academic year)
app.get('/api/leaderboard', async (req, res) => {
  try {
    const { userId, grade } = req.query;
    const filter = { role: { $ne: 'admin' } };
    if (grade) filter.grade = grade;

    const topStudents = await User.find(filter)
      .sort({ score: -1, createdAt: 1 })
      .limit(10)
      .select('name score grade');

    const top10 = topStudents.map((u, i) => ({
      rank: i + 1,
      userId: u._id.toString(),
      name: u.name,
      score: u.score || 0,
      grade: u.grade || ''
    }));

    let myScore = 0;
    let myRank = null;

    if (userId) {
      const me = await User.findById(userId).select('score name grade');
      if (me) {
        myScore = me.score || 0;
        const rankFilter = { role: { $ne: 'admin' }, score: { $gt: myScore } };
        const rankGrade = grade || me.grade;
        if (rankGrade) rankFilter.grade = rankGrade;
        const higherCount = await User.countDocuments(rankFilter);
        myRank = higherCount + 1;
      }
    }

    res.json({ top10, myScore, myRank });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Check course progress and certificate eligibility
app.get('/api/courses/:courseId/progress/:userId', async (req, res) => {
  try {
    const { courseId, userId } = req.params;

    // 1. Get Course and total lessons
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({ error: 'الكورس غير موجود' });
    }

    // Lessons list
    const lessonsCount = course.lessons && course.lessons.length > 0 ? course.lessons.length : 0;

    // 2. Get completed lessons
    const completedProgress = await LessonProgress.find({
      userId,
      courseId,
      completed: true
    });
    const completedLessonIndices = completedProgress.map(p => p.lessonIndex);

    // If lessonsCount is 0, then we consider the single main video completed
    const allVideosWatched = lessonsCount === 0 || completedLessonIndices.length >= lessonsCount;

    // 3. Get all quizzes for this course
    const quizzes = await Quiz.find({ courseId });

    // 4. Get student's submissions for this course
    const submissions = await Submission.find({ userId, courseId });

    // 5. Check if all quizzes are passed with score >= 70
    let allQuizzesPassed = true;
    const quizDetails = [];

    for (const quiz of quizzes) {
      const quizSubs = submissions.filter(s => s.quizId?.toString() === quiz._id.toString());
      const maxScore = quizSubs.length > 0 ? Math.max(...quizSubs.map(s => s.score || 0)) : 0;
      const passed = maxScore >= 70;

      if (!passed) {
        allQuizzesPassed = false;
      }

      quizDetails.push({
        quizId: quiz._id,
        title: quiz.title,
        maxScore,
        passed,
        solved: quizSubs.length > 0
      });
    }

    // Eligibility check
    const isEligible = allVideosWatched && allQuizzesPassed;

    res.json({
      completedLessons: completedLessonIndices,
      totalLessons: lessonsCount,
      allVideosWatched,
      quizzes: quizDetails,
      allQuizzesPassed,
      isEligible
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Auth Routes ---
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { 
      email, password, name, role, 
      firstName, middleName, thirdName, lastName,
      phone, grade, isAzhar, parentPhone, governorate, gender 
    } = req.body;
    
    if (!phone) return res.status(400).json({ error: 'رقم الهاتف مطلوب للتسجيل' });

    // Check if phone or email already exists
    const existingPhone = await User.findOne({ phone });
    if (existingPhone) return res.status(400).json({ error: 'رقم الهاتف مسجل بالفعل' });

    if (email) {
      const existingEmail = await User.findOne({ email });
      if (existingEmail) return res.status(400).json({ error: 'البريد الإلكتروني مسجل بالفعل' });
    }
    
    const hashedPassword = await bcrypt.hash(password, 10);
    console.log('📝 Signup attempt for:', phone, email || '(no email)');
    
    const user = new User({ 
      email: email || undefined, 
      password: hashedPassword, 
      name, role,
      firstName, middleName, thirdName, lastName,
      phone, grade, isAzhar, parentPhone, governorate, gender
    });

    await user.save();
    console.log('✅ User saved successfully:', user._id);
    
    res.status(201).json({ message: 'User created successfully', uid: user._id });
  } catch (err) {
    console.error('❌ Signup Error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, password } = req.body;
    console.log('🔑 Login attempt for:', identifier);
    
    const user = await User.findOne({ 
      $or: [{ email: identifier }, { phone: identifier }] 
    }).select('+password');
    
    if (!user) {
      console.log('❌ User not found for identifier:', identifier);
      return res.status(404).json({ error: 'User not found' });
    }
    
    console.log('✅ User found:', user.email || user.phone);
    
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });
    
    const token = jwt.sign({ id: user._id, role: user.role, name: user.name, grade: user.grade }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, role: user.role, name: user.name, uid: user._id, email: user.email, grade: user.grade, phone: user.phone, parentPhone: user.parentPhone });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.get('/api/users', async (req, res) => {
  try {
    const users = await User.find();
    res.json(users.map(u => ({ id: u._id, ...u._doc })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/users/:id', async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Global Settings ---
app.get('/api/settings/global', async (req, res) => {
  try {
    const db = mongoose.connection.db;
    const settings = await db.collection('settings').findOne({ _id: 'global' });
    res.json(settings || {
      welcomeMessage: '',
      subscriptionInstructions: 'الدفع يتم يدوياً (فودافون كاش أو تحويل بنكي). بعد إتمام الدفع، يرجى كتابة اسمك وتفاصيل التحويل في الرسالة أدناه ورفع صورة إيصال الدفع ثم اضغط على "إرسال طلب اشتراك". سيقوم المدير بمراجعة طلبك وتفعيل الكورس لك فوراً.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings/global', async (req, res) => {
  try {
    const db = mongoose.connection.db;
    await db.collection('settings').updateOne(
      { _id: 'global' },
      { $set: req.body },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Course Routes ---
app.get('/api/courses', async (req, res) => {
  try {
    const { grade, userId } = req.query;
    let query = {};
    if (grade || userId) {
      const orConditions = [];
      if (grade) {
        orConditions.push(
          { grade },
          { grade: { $in: [null, ''] } },
          { grade: { $exists: false } }
        );
      }
      if (userId) {
        orConditions.push({ students: userId });
      }
      query = { $or: orConditions };
    }
    const courses = await Course.find(query).sort({ createdAt: -1 });
    const results = [];
    for (const course of courses) {
      const updated = await ensureCourseCoverStored(course);
      results.push(formatCourseResponse(updated));
    }
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.get('/api/courses/:id', async (req, res) => {
  try {
    let course = await Course.findById(req.params.id);
    if (!course) return res.status(404).json({ error: 'Not found' });
    course = await ensureCourseCoverStored(course);
    res.json(formatCourseResponse(course));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getCourseCoverUrl(doc) {
  const thumbnail = (doc.thumbnail || '').trim();
  const imageUrl = (doc.imageUrl || '').trim();
  const legacyImage = (doc.image || '').trim();
  return thumbnail || imageUrl || legacyImage;
}

function isHttpCoverUrl(url) {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
}

function fixLocalhostCoverUrl(url) {
  if (!url || !url.includes('/uploads/')) return url;
  return url.replace(/https?:\/\/localhost:\d+/i, `http://localhost:${PORT}`);
}

async function resolveCourseCoverUrl(cover) {
  if (!cover) return '';
  const trimmed = cover.trim();
  if (isHttpCoverUrl(trimmed)) return fixLocalhostCoverUrl(trimmed);
  if (trimmed.startsWith('data:image')) {
    try {
      const result = await cloudinary.uploader.upload(trimmed, { folder: 'myweb-cit' });
      return result.secure_url;
    } catch (err) {
      console.error('Failed to upload cover to Cloudinary:', err.message);
      return trimmed;
    }
  }
  return '';
}

async function ensureCourseCoverStored(course) {
  const raw = getCourseCoverUrl(course._doc || course);
  if (!raw) return course;

  if (isHttpCoverUrl(raw)) {
    const fixed = fixLocalhostCoverUrl(raw);
    if (fixed !== raw) {
      await Course.findByIdAndUpdate(course._id, { thumbnail: fixed, imageUrl: fixed });
      return Course.findById(course._id);
    }
    return course;
  }

  if (raw.startsWith('data:image')) {
    const url = await resolveCourseCoverUrl(raw);
    if (url && url !== raw) {
      await Course.findByIdAndUpdate(course._id, { thumbnail: url, imageUrl: url });
      return Course.findById(course._id);
    }
  }

  return course;
}

function formatCourseResponse(course) {
  const doc = { id: course._id, ...course._doc };
  const raw = getCourseCoverUrl(doc);
  let cover = '';
  if (isHttpCoverUrl(raw)) {
    cover = fixLocalhostCoverUrl(raw);
  } else if (raw.startsWith('data:image')) {
    cover = raw;
  }
  doc.thumbnail = cover;
  doc.imageUrl = cover;
  return doc;
}

async function normalizeCoursePayload(body) {
  const data = { ...body };
  const cover = await resolveCourseCoverUrl(getCourseCoverUrl(data));
  if (cover) {
    data.thumbnail = cover;
    data.imageUrl = cover;
  } else {
    delete data.thumbnail;
    delete data.imageUrl;
  }
  delete data.image;
  return data;
}

app.post('/api/courses', async (req, res) => {
  try {
    const course = new Course(await normalizeCoursePayload(req.body));
    await course.save();
    res.json(formatCourseResponse(course));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/courses/:id', async (req, res) => {
  try {
    const course = await Course.findByIdAndUpdate(req.params.id, await normalizeCoursePayload(req.body), { new: true });
    res.json(formatCourseResponse(course));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/courses/:id', async (req, res) => {
  try {
    await Course.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Enrollment Requests ---
app.post('/api/enrollments', async (req, res) => {
  try {
    const reqData = new EnrollmentRequest({
      ...req.body,
      message: (req.body.message || '').trim(),
      paymentImageUrl: (req.body.paymentImageUrl || '').trim()
    });
    await reqData.save();
    res.json(formatEnrollmentRequest(reqData, req));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/enrollments', async (req, res) => {
  try {
    const reqs = await EnrollmentRequest.find().sort({ createdAt: -1 });
    res.json(reqs.map(r => formatEnrollmentRequest(r, req)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/enrollments/:id', async (req, res) => {
  try {
    await EnrollmentRequest.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/courses/:id/enroll', async (req, res) => {
  try {
    const { studentId, requestId } = req.body;
    const course = await Course.findByIdAndUpdate(req.params.id, { $addToSet: { students: studentId } }, { new: true });
    if (requestId) {
      await EnrollmentRequest.findByIdAndDelete(requestId);
    }
    res.json(formatCourseResponse(course));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/enrollments/status/:courseId/:userId', async (req, res) => {
  try {
    const reqData = await EnrollmentRequest.findOne({ courseId: req.params.courseId, studentId: req.params.userId });
    res.json(reqData ? formatEnrollmentRequest(reqData, req) : null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  const { identifier } = req.body;
  try {
    const user = await User.findOne({ 
      $or: [{ email: identifier }, { phone: identifier }] 
    });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'Password Reset - Edu_DB',
      text: `Hello ${user.name},\n\nYou requested a password reset. For now, this is a confirmation that your email is recognized. In a full implementation, you would receive a secure link here.\n\nThank you!`
    };

    await transporter.sendMail(mailOptions);
    res.json({ message: 'Reset email sent successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Reviews ---
app.post('/api/reviews', async (req, res) => {
  try {
    const review = new Review(req.body);
    await review.save();
    res.json({ id: review._id, ...review._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Tasks ---
app.get('/api/tasks/:userId', async (req, res) => {
  try {
    const tasks = await Task.find({ userId: req.params.userId }).sort({ createdAt: -1 });
    res.json(tasks.map(t => ({ id: t._id, ...t._doc })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tasks', async (req, res) => {
  try {
    const task = new Task(req.body);
    await task.save();
    res.json({ id: task._id, ...task._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/tasks/:id', async (req, res) => {
  try {
    const task = await Task.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ id: task._id, ...task._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/tasks/:id', async (req, res) => {
  try {
    await Task.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Sessions ---
app.post('/api/sessions', async (req, res) => {
  try {
    const session = new Session(req.body);
    await session.save();
    res.json({ id: session._id, ...session._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sessions/:userId', async (req, res) => {
  try {
    const sessions = await Session.find({ userId: req.params.userId });
    res.json(sessions.map(s => ({ id: s._id, ...s._doc })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Quizzes ---
app.post('/api/quizzes', async (req, res) => {
  try {
    const quiz = new Quiz(req.body);
    await quiz.save();
    res.json({ id: quiz._id, ...quiz._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/quizzes/course/:courseId', async (req, res) => {
  try {
    const quizzes = await Quiz.find({ courseId: req.params.courseId });
    res.json(quizzes.map(q => ({ id: q._id, ...q._doc })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/submissions', async (req, res) => {
  try {
    const data = req.body;
    console.log('📥 Incoming Submission:', data);

    // If student info is missing, try to fetch it from User model
    if (!data.studentName || !data.studentEmail) {
      const user = await User.findById(data.userId);
      if (user) {
        data.studentName = user.name;
        data.studentEmail = user.email;
      }
    }

    const sub = new Submission(data);
    await sub.save();
    console.log('✅ Submission Saved Successfully');
    res.json({ id: sub._id, ...sub._doc });
  } catch (err) {
    console.error('❌ Submission Error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/submissions', async (req, res) => {
  try {
    const subs = await Submission.find().sort({ createdAt: -1 });
    res.json(subs.map(s => ({ 
      id: s._id, 
      ...s._doc,
      submittedAt: s.createdAt // Ensure date is passed
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Chat ---
app.get('/api/messages/:courseId', async (req, res) => {
  try {
    const msgs = await Message.find({ courseId: req.params.courseId }).sort({ createdAt: 1 });
    res.json(msgs.map(m => ({ id: m._id, ...m._doc })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/messages', async (req, res) => {
  try {
    const msg = new Message(req.body);
    await msg.save();
    res.json({ id: msg._id, ...msg._doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/certificates', async (req, res) => {
  try {
    const { userId, courseId } = req.body;
    if (!userId || !courseId) {
      return res.status(400).json({ error: 'userId and courseId are required' });
    }

    // Verify progress
    const course = await Course.findById(courseId);
    if (!course) return res.status(404).json({ error: 'Course not found' });

    const lessonsCount = course.lessons && course.lessons.length > 0 ? course.lessons.length : 0;
    const completedProgress = await LessonProgress.find({ userId, courseId, completed: true });
    const completedLessonIndices = completedProgress.map(p => p.lessonIndex);
    const allVideosWatched = lessonsCount === 0 || completedLessonIndices.length >= lessonsCount;

    const quizzes = await Quiz.find({ courseId });
    const submissions = await Submission.find({ userId, courseId });

    let allQuizzesPassed = true;
    for (const quiz of quizzes) {
      const quizSubs = submissions.filter(s => s.quizId?.toString() === quiz._id.toString());
      const maxScore = quizSubs.length > 0 ? Math.max(...quizSubs.map(s => s.score || 0)) : 0;
      if (maxScore < 70) {
        allQuizzesPassed = false;
        break;
      }
    }

    if (!allVideosWatched || !allQuizzesPassed) {
      return res.status(400).json({ error: 'عذراً، يجب عليك مشاهدة كافة الدروس واجتياز كل الاختبارات بنسبة 70% أو أكثر أولاً' });
    }

    const db = mongoose.connection.db;
    // Check if certificate already exists to avoid duplicates
    const existingCert = await db.collection('certificates').findOne({ userId, courseId });
    if (existingCert) {
      return res.json({ success: true, id: existingCert._id, message: 'الشهادة مصدرة بالفعل' });
    }

    const result = await db.collection('certificates').insertOne(req.body);
    res.json({ success: true, id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/certificates/:userId', async (req, res) => {
  try {
    const db = mongoose.connection.db;
    const certs = await db.collection('certificates').find({ userId: req.params.userId }).toArray();
    res.json(certs.map(c => ({ id: c._id, ...c })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Student Stats API
app.get('/api/student/stats/:userId', async (req, res) => {
  try {
    const userId = req.params.userId;
    
    // 1. Joined Courses
    const joinedCoursesCount = await Course.countDocuments({ students: userId });
    
    // 2. Completed Courses (Assuming 70%+ score in at least one quiz for the course counts as completion)
    // In a real app, this would be more complex (tracking all lessons)
    const completions = await Submission.find({ userId, score: { $gte: 70 } }).distinct('courseId');
    const completedCoursesCount = completions.length;
    
    // 3. Saved Videos (Assuming a placeholder for now as we haven't implemented video saving yet)
    const savedVideosCount = 0; 
    
    // 4. Weekly Activity (Sessions in the last 7 days)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const sessions = await Session.find({ 
      userId, 
      createdAt: { $gte: sevenDaysAgo } 
    });
    
    // Format sessions into days (Saturday to Friday)
    const days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const activity = days.map(day => ({ name: day, value: 0 }));
    
    sessions.forEach(s => {
      const dayIndex = new Date(s.createdAt).getDay();
      // Map JS getDay() (0=Sun) to our Arabic days array
      activity[dayIndex].value += s.duration;
    });

    // 5. Total Progress Percentage (Mock logic: (completed / total) * 100)
    const progress = joinedCoursesCount > 0 ? Math.round((completedCoursesCount / joinedCoursesCount) * 100) : 0;

    res.json({
      joinedCourses: joinedCoursesCount,
      completedCourses: completedCoursesCount,
      savedVideos: savedVideosCount,
      progress: progress,
      activity: activity
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

module.exports = app;
