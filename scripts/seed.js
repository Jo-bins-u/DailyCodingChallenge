require("dotenv").config();
const mongoose = require("mongoose");

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  console.error("MONGODB_URI is missing. Add it to .env or set it in PowerShell first.");
  process.exit(1);
}

const studentSchema = new mongoose.Schema(
  {
    name: String,
    email: { type: String, lowercase: true },
    className: String,
    regNo: String,
    totalDays: Number,
    daysMissed: Number,
    totalAttempts: Number,
    department: String
  },
  { collection: "students" }
);

const facultyUserSchema = new mongoose.Schema(
  {
    email: { type: String, lowercase: true },
    password: String,
    role: String
  },
  { collection: "facultyUsers" }
);

const challengeSchema = new mongoose.Schema(
  {
    title: String,
    department: String,
    link: String,
    date: String
  },
  { collection: "challenges" }
);

const Student = mongoose.model("SeedStudent", studentSchema);
const FacultyUser = mongoose.model("SeedFacultyUser", facultyUserSchema);
const Challenge = mongoose.model("SeedChallenge", challengeSchema);

async function seed() {
  await mongoose.connect(mongoUri);

  await FacultyUser.updateOne(
    { email: "admin@example.com" },
    { $set: { email: "admin@example.com", password: "admin123", role: "admin" } },
    { upsert: true }
  );

  console.log("Seed data inserted.");
  console.log("Admin login: admin@example.com / admin123");

  await mongoose.disconnect();
}

seed().catch(async err => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
