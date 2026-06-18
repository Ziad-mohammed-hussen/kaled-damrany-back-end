const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true }, // Full Name (can be concatenated from parts)
  firstName: String,
  middleName: String,
  thirdName: String,
  lastName: String,
  email: { type: String, unique: true, sparse: true }, // Optional email
  password: { type: String, required: true, select: false },
  phone: { type: String, unique: true, sparse: true }, // sparse allows multiple nulls if any
  grade: String, // '1', '2', '3' for 1st, 2nd, 3rd Secondary
  isAzhar: { type: Boolean, default: false },
  parentPhone: String,
  governorate: String,
  gender: String, // 'male', 'female'
  role: { type: String, default: 'student' },
  score: { type: Number, default: 0 },
}, { timestamps: true });

const courseSchema = new mongoose.Schema({
  title: String,
  description: String,
  price: Number,
  instructorId: String,
  instructorName: String,
  students: [String],
  imageUrl: String,
  thumbnail: String,
  content: String,
  grade: String, // '1', '2', '3' to match student grade
  category: String,
  lessons: [{ title: String, url: String }],
  resources: [{
    title: String,
    type: { type: String }, // 'pdf' or 'link'
    url: String
  }]
}, { timestamps: true });

const enrollmentRequestSchema = new mongoose.Schema({
  courseId: String,
  courseTitle: String,
  studentId: String,
  studentName: String,
  message: String,
  paymentImageUrl: String,
  status: { type: String, default: 'pending' } // pending, approved, rejected
}, { timestamps: true });

const reviewSchema = new mongoose.Schema({
  courseId: String,
  userId: String,
  userName: String,
  rating: Number,
  comment: String,
}, { timestamps: true });

const messageSchema = new mongoose.Schema({
  courseId: String,
  userId: String,
  userName: String,
  text: String,
}, { timestamps: true });

const taskSchema = new mongoose.Schema({
  userId: String,
  title: String,
  status: { type: String, default: 'pending' },
}, { timestamps: true });

const sessionSchema = new mongoose.Schema({
  userId: String,
  duration: Number,
}, { timestamps: true });

const quizSchema = new mongoose.Schema({
  courseId: String,
  title: String,
  questions: Array,
}, { timestamps: true });

const submissionSchema = new mongoose.Schema({
  quizId: String,
  courseId: String,
  courseTitle: String,
  userId: String,
  studentName: String,
  studentEmail: String,
  answers: Array,
  score: Number,
  totalScore: Number
}, { timestamps: true });

const lessonProgressSchema = new mongoose.Schema({
  userId: { type: String, required: true },
  courseId: { type: String, required: true },
  lessonIndex: { type: Number, required: true },
  completed: { type: Boolean, default: true },
  pointsAwarded: { type: Number, default: 0 }
}, { timestamps: true });
lessonProgressSchema.index({ userId: 1, courseId: 1, lessonIndex: 1 }, { unique: true });

module.exports = {
  User: mongoose.model('User', userSchema),
  Course: mongoose.model('Course', courseSchema),
  EnrollmentRequest: mongoose.model('EnrollmentRequest', enrollmentRequestSchema),
  Review: mongoose.model('Review', reviewSchema),
  Message: mongoose.model('Message', messageSchema),
  Task: mongoose.model('Task', taskSchema),
  Session: mongoose.model('Session', sessionSchema),
  Quiz: mongoose.model('Quiz', quizSchema),
  Submission: mongoose.model('Submission', submissionSchema),
  LessonProgress: mongoose.model('LessonProgress', lessonProgressSchema)
};
