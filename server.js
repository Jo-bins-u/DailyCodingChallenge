require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const path = require("path");
const multer = require("multer");
const xlsx = require("xlsx");

const upload = multer({ storage: multer.memoryStorage() });
const app = express();
app.use(express.json());

const pages = {
  "/": "index.html",
  "/index.html": "index.html",
  "/student.html": "student.html",
  "/faculty.html": "faculty.html",
  "/admin.html": "admin.html"
};

Object.entries(pages).forEach(([route, file]) => {
  app.get(route, (req, res) => {
    res.sendFile(path.join(__dirname, file));
  });
});

app.use(express.static(path.join(__dirname, "public")));

const mongoUri = process.env.MONGODB_URI;
let dbReady = false;

if (mongoUri) {
  mongoose
    .connect(mongoUri)
    .then(() => {
      dbReady = true;
      console.log("MongoDB connected");
    })
    .catch(err => {
      console.error("MongoDB connection failed:", err.message);
    });
} else {
  console.warn("MONGODB_URI is not set. Database routes will fail until it is configured.");
}

function requireDb(req, res, next) {
  if (!dbReady) {
    return res.status(503).json({
      error: "Database is not connected. Set MONGODB_URI and restart the server."
    });
  }

  next();
}

const studentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    className: { type: String, required: true, trim: true },
    regNo: { type: String, required: true, trim: true, unique: true },
    totalDays: { type: Number, default: 0 },
    daysMissed: { type: Number, default: 0 },
    totalAttempts: { type: Number, default: 0 },
    department: { type: String, required: true, trim: true }
  },
  { timestamps: true, collection: "students" }
);

const facultyUserSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    password: { type: String, required: true },
    role: { type: String, enum: ["faculty", "admin"], default: "faculty" },
    assignedClasses: [{ type: String }]
  },
  { timestamps: true, collection: "facultyUsers" }
);

const mcqSchema = new mongoose.Schema({
  questionText: { type: String, required: true },
  options: [{ type: String, required: true }],
  correctAnswer: { type: String, required: true }
});

const codingProblemSchema = new mongoose.Schema({
  title: { type: String, required: true },
  description: { type: String, required: true },
  boilerplate: { type: String },
  testCases: [{ input: String, expectedOutput: String }]
});

const dailyChallengeSchema = new mongoose.Schema(
  {
    date: { type: String, required: true, trim: true },
    department: { type: String, required: true, trim: true },
    mcqs: [mcqSchema],
    codingProblem: codingProblemSchema
  },
  { timestamps: true, collection: "dailyChallenges" }
);

const submissionSchema = new mongoose.Schema(
  {
    studentRegNo: { type: String, required: true },
    challengeId: { type: mongoose.Schema.Types.ObjectId, ref: 'DailyChallenge', required: true },
    mcqAnswers: [{ type: String }],
    mcqScore: { type: Number },
    code: { type: String },
    language: { type: String },
    codeStatus: { type: String, enum: ['Passed', 'Failed', 'Error', 'Pending'], default: 'Pending' },
    codeOutput: { type: String }
  },
  { timestamps: true, collection: "submissions" }
);

const Student = mongoose.model("Student", studentSchema);
const FacultyUser = mongoose.model("FacultyUser", facultyUserSchema);
const DailyChallenge = mongoose.model("DailyChallenge", dailyChallengeSchema);
const Submission = mongoose.model("Submission", submissionSchema);

const studentHeaders = [
  "Name",
  "Email",
  "Class",
  "Reg No",
  "Total Days",
  "Days Missed",
  "Total Attempts",
  "Department"
];

const challengeHeaders = ["Date", "Department", "Coding Problem", "MCQs", "ID"];

function studentToRow(student, stats = {}) {
  return [
    student.name,
    student.email,
    student.className,
    student.regNo,
    String(stats.totalDays ?? student.totalDays ?? 0),
    String(stats.daysMissed ?? student.daysMissed ?? 0),
    String(stats.totalAttempts ?? student.totalAttempts ?? 0),
    student.department
  ];
}

async function buildStudentRows(students) {
  const departments = [...new Set(students.map(s => s.department).filter(Boolean))];
  const regNos = students.map(s => s.regNo);
  const [challenges, submissions] = await Promise.all([
    DailyChallenge.find({ department: { $in: departments } }).select("_id department").lean(),
    Submission.find({ studentRegNo: { $in: regNos } }).select("studentRegNo challengeId").lean()
  ]);

  const challengesByDepartment = {};
  challenges.forEach(challenge => {
    if (!challengesByDepartment[challenge.department]) challengesByDepartment[challenge.department] = [];
    challengesByDepartment[challenge.department].push(challenge);
  });

  const submissionsByStudent = {};
  submissions.forEach(submission => {
    if (!submissionsByStudent[submission.studentRegNo]) submissionsByStudent[submission.studentRegNo] = [];
    submissionsByStudent[submission.studentRegNo].push(submission);
  });

  return students.map(student => {
    const departmentChallenges = challengesByDepartment[student.department] || [];
    const studentSubmissions = submissionsByStudent[student.regNo] || [];
    const submittedChallengeIds = new Set(studentSubmissions.map(sub => sub.challengeId?.toString()).filter(Boolean));
    const totalDays = departmentChallenges.length;
    const attendedDays = departmentChallenges.filter(ch => submittedChallengeIds.has(ch._id.toString())).length;

    return studentToRow(student, {
      totalDays,
      daysMissed: Math.max(totalDays - attendedDays, 0),
      totalAttempts: studentSubmissions.length
    });
  });
}

function challengeToRow(challenge) {
  return [
    challenge.date, 
    challenge.department, 
    challenge.codingProblem?.title || "No coding problem", 
    `${(challenge.mcqs || []).length} MCQs`,
    challenge._id.toString()
  ];
}

// ========== LOGIN ROUTES ==========

app.post("/login", requireDb, async (req, res) => {
  try {
    const identifier = (req.body.identifier || "").trim().toLowerCase();
    const password = req.body.password || "";

    // Check Student first (using regNo as password)
    const student = await Student.findOne({ email: identifier, regNo: password }).lean();
    if (student) {
      return res.json({ success: true, role: "student", identifier: student.regNo });
    }

    // Check Faculty/Admin
    const user = await FacultyUser.findOne({ email: identifier, password }).lean();
    if (user) {
      return res.json({ success: true, role: user.role, identifier: user.email, assignedClasses: user.assignedClasses || [] });
    }

    res.status(401).json({ success: false, message: "Invalid credentials" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Login failed" });
  }
});

app.get("/db-status", (req, res) => {
  res.json({
    success: dbReady,
    database: "mongodb",
    state: mongoose.connection.readyState
  });
});

// ========== STUDENT ROUTES ==========

app.get("/students", requireDb, async (req, res) => {
  try {
    const role = req.headers['x-user-role'];
    const email = req.headers['x-user-email'];
    
    let query = {};
    if (role === 'faculty') {
      const user = await FacultyUser.findOne({ email }).lean();
      if (!user) return res.json([studentHeaders]);
      query = { className: { $in: user.assignedClasses || [] } };
    }

    const students = await Student.find(query).sort({ name: 1 }).lean();
    res.json([studentHeaders, ...(await buildStudentRows(students))]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch students" });
  }
});

app.get("/students/class/:className", requireDb, async (req, res) => {
  try {
    const role = req.headers['x-user-role'];
    const email = req.headers['x-user-email'];
    const className = req.params.className;

    if (role === 'faculty') {
      const user = await FacultyUser.findOne({ email }).lean();
      if (!user || !(user.assignedClasses || []).includes(className)) {
        return res.status(403).json({ error: "Access denied to this class" });
      }
    }

    const students = await Student.find({ className }).sort({ name: 1 }).lean();
    res.json([studentHeaders, ...(await buildStudentRows(students))]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch students by class" });
  }
});

app.get("/classes", requireDb, async (req, res) => {
  try {
    const role = req.headers['x-user-role'];
    const email = req.headers['x-user-email'];

    if (role === 'faculty') {
      const user = await FacultyUser.findOne({ email }).lean();
      if (!user) return res.json([]);
      return res.json(user.assignedClasses || []);
    }

    const classes = await Student.distinct("className");
    res.json(classes.filter(Boolean).sort());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch classes" });
  }
});

app.post("/addStudent", requireDb, async (req, res) => {
  try {
    const { name, email, className, regNo, department } = req.body;

    if (!name || !email || !className || !regNo || !department) {
      return res.status(400).json({ error: "All fields are required" });
    }

    const existing = await Student.findOne({ regNo });
    if (existing) {
      return res.status(400).json({ error: "Student with this Reg No already exists" });
    }

    await Student.create({ name, email, className, regNo, department });
    res.json({ success: true, message: "Student added successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to add student" });
  }
});

app.post("/uploadStudents", requireDb, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    
    const workbook = xlsx.read(req.file.buffer, { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);

    if (!data || data.length === 0) {
      return res.status(400).json({ error: "The uploaded file is empty." });
    }

    let addedCount = 0;
    const headersFound = Object.keys(data[0] || {}).map(k => k.trim());

    for (const row of data) {
      const getVal = (keyNames) => {
        const key = Object.keys(row).find(k => keyNames.includes(k.toLowerCase().trim()));
        return key ? String(row[key]).trim() : null;
      };

      const name = getVal(['name', 'student name', 'full name']);
      const email = getVal(['email', 'email address', 'mail id', 'email id']);
      const className = getVal(['class', 'classname', 'course', 'section']);
      const regNo = getVal(['reg no', 'regno', 'register number', 'roll no', 'rollno', 'register no']);
      const department = getVal(['department', 'dept', 'branch']);

      if (name && email && className && regNo && department) {
        await Student.updateOne(
          { regNo },
          { $set: { name, email: email.toLowerCase(), className, regNo, department } },
          { upsert: true }
        );
        addedCount++;
      }
    }

    if (addedCount === 0) {
      return res.status(400).json({ error: `No valid rows found. Headers found: ${headersFound.join(', ')}. Required: Name, Email, Class, Reg No, Department.` });
    }

    res.json({ success: true, message: `Successfully processed ${addedCount} students.` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to process file" });
  }
});

app.get("/faculties", requireDb, async (req, res) => {
  try {
    const faculties = await FacultyUser.find({ role: "faculty" }).sort({ email: 1 }).lean();
    res.json([
      ["Email", "Role", "Classes"],
      ...faculties.map(f => [f.email, f.role, (f.assignedClasses || []).join(', ')])
    ]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch faculties" });
  }
});

app.post("/addFaculty", requireDb, async (req, res) => {
  try {
    const { email, password, assignedClasses } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });
    
    const existing = await FacultyUser.findOne({ email: email.toLowerCase() });
    if (existing) return res.status(400).json({ error: "Faculty with this email already exists" });

    const classesArray = assignedClasses ? assignedClasses.split(',').map(c => c.trim()).filter(Boolean) : [];

    await FacultyUser.create({ email: email.toLowerCase(), password, role: "faculty", assignedClasses: classesArray });
    res.json({ success: true, message: "Faculty added successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to add faculty" });
  }
});

app.post("/updateFacultyClasses", requireDb, async (req, res) => {
  try {
    const { email, assignedClasses } = req.body;
    if (!email) return res.status(400).json({ error: "Email required" });
    const classesArray = assignedClasses ? assignedClasses.split(',').map(c => c.trim()).filter(Boolean) : [];
    
    await FacultyUser.updateOne({ email: email.toLowerCase() }, { $set: { assignedClasses: classesArray } });
    res.json({ success: true, message: "Classes updated successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to update classes" });
  }
});

// ========== QUESTION FINDER ROUTES ==========

app.post("/api/ai/search", async (req, res) => {
  const topic = (req.body.topic || "arrays").trim();
  const difficulty = (req.body.difficulty || "medium").toLowerCase();
  const language = (req.body.language || "python").trim();
  const type = (req.body.type || "bundle").toLowerCase();

  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: "GROQ_API_KEY is not configured. Please add it to your .env file to use the AI Suggestion feature." });
  }

  try {
    let prompt;
    if (type === "mcq") {
      prompt = `You are a coding challenge generator. Generate a single ${difficulty} difficulty multiple choice question about "${topic}".
Return ONLY valid JSON with no markdown formatting. The JSON must exactly match this structure:
{
  "questionText": "string (the question about ${topic})",
  "options": ["string", "string", "string", "string"],
  "correctAnswer": "string (must exactly match one of the options)"
}`;
    } else {
      prompt = `You are a coding challenge generator for computer science students. Generate a ${difficulty} difficulty daily bundle about "${topic}" for ${language}.
Return ONLY valid JSON with no markdown formatting, no backticks, and no explanations. The JSON must exactly match this structure:
{
  "codingProblem": {
    "title": "string (the problem title)",
    "problem": "string (the problem description and rules)",
    "example_input": "string",
    "example_output": "string",
    "example_explanation": "string",
    "hint": "string",
    "boilerplate": "string (the starting code function for the student AND an example print statement calling the function so the student can see output in ${language})"
  },
  "mcqs": [
    {
      "questionText": "string (a multiple choice question about ${topic})",
      "options": ["string", "string", "string", "string"],
      "correctAnswer": "string (must exactly match one of the options)"
    },
    {
      "questionText": "string (another multiple choice question about ${topic})",
      "options": ["string", "string", "string", "string"],
      "correctAnswer": "string"
    }
  ]
}`;
    }

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.1-8b-instant",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        response_format: { type: "json_object" }
      })
    });

    const data = await groqRes.json();
    if (!data.choices || !data.choices[0]) throw new Error("Invalid response from Groq");

    let rawContent = data.choices[0].message.content;
    // Strip potential markdown JSON formatting
    if (rawContent.startsWith('\`\`\`json')) {
      rawContent = rawContent.replace(/^\`\`\`json/, '');
      rawContent = rawContent.replace(/\`\`\`$/, '');
    } else if (rawContent.startsWith('\`\`\`')) {
      rawContent = rawContent.replace(/^\`\`\`/, '');
      rawContent = rawContent.replace(/\`\`\`$/, '');
    }

    const content = JSON.parse(rawContent.trim());
    
    res.json({
      success: true,
      bundle: {
        ...content,
        topic,
        difficulty,
        language,
        source: "Groq AI"
      }
    });
  } catch (err) {
    console.error("Groq AI Error:", err);
    res.status(500).json({ error: "Failed to generate AI question. Please check server logs." });
  }
});

// ========== CHALLENGE ROUTES ==========

app.get("/departments", requireDb, async (req, res) => {
  try {
    const departments = await Student.distinct("department");
    res.json(departments.filter(Boolean).sort());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch departments" });
  }
});

app.post("/createDailyChallenge", requireDb, async (req, res) => {
  try {
    const { date, department, mcqs, codingProblem } = req.body;
    if (!date || !department || !mcqs || !codingProblem) {
      return res.status(400).json({ error: "All daily bundle fields are required" });
    }
    await DailyChallenge.create({ date, department, mcqs, codingProblem });
    res.json({ success: true, message: "Daily bundle published successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to add daily challenge" });
  }
});

app.post("/submitDailyChallenge", requireDb, async (req, res) => {
  try {
    const { studentRegNo, challengeId, mcqAnswers, code, language } = req.body;
    
    const challenge = await DailyChallenge.findById(challengeId);
    if (!challenge) return res.status(404).json({ error: "Challenge not found" });

    const existingSubmission = await Submission.findOne({ studentRegNo, challengeId }).lean();
    if (existingSubmission) {
      return res.status(409).json({
        error: "You have already submitted this challenge.",
        alreadySubmitted: true
      });
    }

    let mcqScore = 0;
    if (mcqAnswers && Array.isArray(mcqAnswers)) {
      challenge.mcqs.forEach((mcq, idx) => {
        if (mcqAnswers[idx] === mcq.correctAnswer) mcqScore++;
      });
    }

    let codeStatus = 'Pending';
    let codeOutput = '';

    if (code && language) {
      const langMap = {
        'python': 100,
        'java': 91,
        'c': 103,
        'cpp': 105
      };
      const language_id = langMap[language] || 100;

      const judgeRes = await fetch('https://ce.judge0.com/submissions?base64_encoded=false&wait=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language_id: language_id,
          source_code: code
        })
      });
      const judgeData = await judgeRes.json();
      
      if (judgeData.status && judgeData.status.id === 3) {
        codeStatus = 'Passed';
        codeOutput = (judgeData.stdout || '').trim() || 'Success! (No output generated. Add print statements to your code to see results here.)';
      } else {
        codeStatus = 'Error';
        codeOutput = judgeData.compile_output || judgeData.stderr || judgeData.message || 'Execution failed';
      }
    }

    await Submission.create({
      studentRegNo, challengeId, mcqAnswers, mcqScore, code, language, codeStatus, codeOutput
    });

    res.json({ success: true, mcqScore, codeStatus, codeOutput });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to submit challenge" });
  }
});

app.get("/challenges", requireDb, async (req, res) => {
  try {
    const challenges = await DailyChallenge.find().sort({ date: 1, createdAt: 1 }).lean();
    res.json([challengeHeaders, ...challenges.map(challengeToRow)]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch challenges" });
  }
});

app.get("/challenges/:department", requireDb, async (req, res) => {
  try {
    const challenges = await DailyChallenge.find({ department: req.params.department })
      .sort({ date: 1, createdAt: 1 }).lean();
    res.json([challengeHeaders, ...challenges.map(challengeToRow)]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch challenges by department" });
  }
});

app.get("/challenge/:id", requireDb, async (req, res) => {
  try {
    const challenge = await DailyChallenge.findById(req.params.id).lean();
    if (!challenge) return res.status(404).json({ error: "Not found" });

    const studentRegNo = req.query.studentRegNo;
    const submission = studentRegNo
      ? await Submission.findOne({ studentRegNo, challengeId: challenge._id }).sort({ createdAt: -1 }).lean()
      : null;
    const hasSubmitted = Boolean(submission);

    const sanitized = {
      ...challenge,
      mcqs: (challenge.mcqs || []).map(mcq => ({
        _id: mcq._id,
        questionText: mcq.questionText,
        options: mcq.options,
        correctAnswer: hasSubmitted ? mcq.correctAnswer : undefined
      })),
      hasSubmitted,
      submission: submission ? {
        mcqAnswers: submission.mcqAnswers || [],
        mcqScore: submission.mcqScore,
        code: submission.code,
        language: submission.language,
        codeStatus: submission.codeStatus,
        codeOutput: submission.codeOutput,
        submittedAt: submission.createdAt
      } : null
    };

    res.json(sanitized);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch challenge" });
  }
});

app.post("/api/solution", async (req, res) => {
  const { problemTitle, problemDescription, language } = req.body;

  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: "GROQ_API_KEY not configured." });
  }

  try {
    const prompt = `You are a coding instructor. A student has already submitted this challenge, so it is now okay to reveal the reference answer.

Problem title: ${problemTitle || "Coding Challenge"}
Problem description:
${problemDescription || "No description provided."}

Use exactly these plain-text section labels, with blank lines between sections:
Correct Approach
Reference Solution
Why It Works

Do not use Markdown formatting, asterisks, or code fences. Keep it concise but detailed enough for a student to learn from. Write the reference solution in ${language || "python"}.`;

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.1-8b-instant",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: 900
      })
    });

    const data = await groqRes.json();
    if (!data.choices || !data.choices[0]) throw new Error("Invalid Groq response");

    res.json({ success: true, solution: data.choices[0].message.content.trim() });
  } catch (err) {
    console.error("Solution Error:", err);
    res.status(500).json({ error: "Failed to generate solution explanation." });
  }
});

// ========== SMART HINTS ==========

app.post("/api/hint", async (req, res) => {
  const { problemTitle, problemDescription, currentCode } = req.body;

  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: "GROQ_API_KEY not configured." });
  }

  try {
    const prompt = `You are a helpful coding tutor for computer science students.
A student is working on the following problem:

PROBLEM TITLE: ${problemTitle || "Coding Challenge"}
PROBLEM DESCRIPTION: ${problemDescription || "No description provided."}

STUDENT'S CURRENT CODE:
${currentCode ? currentCode.trim() : "(Student has not written any code yet)"}

Give a SHORT, helpful hint (2-4 sentences max). Do NOT reveal the full solution or write any code for them.
Focus on the right approach, algorithm, or data structure to think about. Be encouraging.`;

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.1-8b-instant",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.6,
        max_tokens: 150
      })
    });

    const data = await groqRes.json();
    if (!data.choices || !data.choices[0]) throw new Error("Invalid Groq response");

    const hint = data.choices[0].message.content.trim();
    res.json({ success: true, hint });
  } catch (err) {
    console.error("Hint Error:", err);
    res.status(500).json({ error: "Failed to generate hint." });
  }
});

// ========== AT-RISK ANALYTICS ==========

app.get("/api/analytics/risk", requireDb, async (req, res) => {
  try {
    const students = await Student.find().lean();
    const submissions = await Submission.find().lean();
    const challenges = await DailyChallenge.find().select("_id department").lean();
    const challengesByDepartment = {};
    challenges.forEach(challenge => {
      if (!challengesByDepartment[challenge.department]) challengesByDepartment[challenge.department] = [];
      challengesByDepartment[challenge.department].push(challenge);
    });

    // Group submissions by student reg no
    const subsByStudent = {};
    submissions.forEach(s => {
      if (!subsByStudent[s.studentRegNo]) subsByStudent[s.studentRegNo] = [];
      subsByStudent[s.studentRegNo].push(s);
    });

    const now = Date.now();

    const report = students.map(student => {
      const subs = subsByStudent[student.regNo] || [];
      const departmentChallenges = challengesByDepartment[student.department] || [];
      const submittedChallengeIds = new Set(
        subs
          .map(sub => sub.challengeId?.toString())
          .filter(Boolean)
      );
      const totalDays = departmentChallenges.length;
      const attendedDays = departmentChallenges.filter(ch => submittedChallengeIds.has(ch._id.toString())).length;
      const daysMissed = Math.max(totalDays - attendedDays, 0);

      // 1. Attendance score (higher missed = higher risk)
      const attendanceRate = totalDays > 0 ? attendedDays / totalDays : 1;
      const attendanceRisk = (1 - attendanceRate) * 35;

      // 2. MCQ score (average across all submissions)
      const subsWithMcq = subs.filter(s => s.mcqScore != null);
      let mcqRisk = 15; // default mid-risk if no data
      if (subsWithMcq.length > 0) {
        const avgMcq = subsWithMcq.reduce((acc, s) => acc + (s.mcqScore || 0), 0) / subsWithMcq.length;
        // assume 2 MCQs per bundle, so max is 2
        const mcqRate = avgMcq / 2;
        mcqRisk = (1 - mcqRate) * 25;
      }

      // 3. Code pass rate
      let codeRisk = 15; // default mid-risk
      if (subs.length > 0) {
        const passed = subs.filter(s => s.codeStatus === "Passed").length;
        const codeRate = passed / subs.length;
        codeRisk = (1 - codeRate) * 25;
      }

      // 4. Inactivity (days since last submission)
      let inactivityRisk = 15;
      if (subs.length > 0) {
        const lastSub = subs.reduce((latest, s) =>
          new Date(s.createdAt) > new Date(latest.createdAt) ? s : latest, subs[0]);
        const daysSince = (now - new Date(lastSub.createdAt).getTime()) / (1000 * 60 * 60 * 24);
        inactivityRisk = Math.min(daysSince / 14, 1) * 15; // max risk after 14 days inactive
      }

      const riskScore = Math.round(attendanceRisk + mcqRisk + codeRisk + inactivityRisk);
      const riskTier = riskScore < 35 ? "On Track" : riskScore < 65 ? "Watch" : "At Risk";

      return {
        name: student.name,
        regNo: student.regNo,
        className: student.className,
        department: student.department,
        totalSubmissions: subs.length,
        attendancePct: totalDays > 0 ? Math.round(attendanceRate * 100) : null,
        avgMcqScore: subsWithMcq.length > 0
          ? (subsWithMcq.reduce((a, s) => a + (s.mcqScore || 0), 0) / subsWithMcq.length).toFixed(1)
          : null,
        riskScore,
        riskTier
      };
    });

    // Sort: At Risk first, then Watch, then On Track
    const tierOrder = { "At Risk": 0, "Watch": 1, "On Track": 2 };
    report.sort((a, b) => tierOrder[a.riskTier] - tierOrder[b.riskTier] || b.riskScore - a.riskScore);

    res.json({ success: true, report });
  } catch (err) {
    console.error("Risk analytics error:", err);
    res.status(500).json({ error: "Failed to compute risk report." });
  }
});

app.get("/api/students/:regNo/review", requireDb, async (req, res) => {
  try {
    const role = req.headers['x-user-role'];
    const email = req.headers['x-user-email'];
    const regNo = req.params.regNo;

    const student = await Student.findOne({ regNo }).lean();
    if (!student) return res.status(404).json({ error: "Student not found." });

    if (role === "faculty") {
      const user = await FacultyUser.findOne({ email }).lean();
      if (!user || !(user.assignedClasses || []).includes(student.className)) {
        return res.status(403).json({ error: "Access denied to this student." });
      }
    }

    const submissions = await Submission.find({ studentRegNo: regNo })
      .populate("challengeId", "date department codingProblem")
      .sort({ createdAt: -1 })
      .lean();

    const departmentChallenges = await DailyChallenge.find({ department: student.department })
      .select("_id")
      .lean();
    const submittedChallengeIds = new Set(
      submissions
        .map(sub => sub.challengeId?._id?.toString() || sub.challengeId?.toString())
        .filter(Boolean)
    );
    const totalDays = departmentChallenges.length;
    const attendedDays = departmentChallenges.filter(ch => submittedChallengeIds.has(ch._id.toString())).length;
    const daysMissed = Math.max(totalDays - attendedDays, 0);
    const attendanceRate = totalDays > 0 ? attendedDays / totalDays : 1;
    const attendanceRisk = (1 - attendanceRate) * 35;

    const subsWithMcq = submissions.filter(s => s.mcqScore != null);
    const avgMcqScore = subsWithMcq.length > 0
      ? subsWithMcq.reduce((acc, s) => acc + (s.mcqScore || 0), 0) / subsWithMcq.length
      : null;
    const mcqRisk = avgMcqScore == null ? 15 : (1 - (avgMcqScore / 2)) * 25;

    const passedCode = submissions.filter(s => s.codeStatus === "Passed").length;
    const codePassRate = submissions.length > 0 ? passedCode / submissions.length : null;
    const codeRisk = codePassRate == null ? 15 : (1 - codePassRate) * 25;

    let inactivityRisk = 15;
    let lastSubmissionAt = null;
    if (submissions.length > 0) {
      lastSubmissionAt = submissions[0].createdAt;
      const daysSince = (Date.now() - new Date(lastSubmissionAt).getTime()) / (1000 * 60 * 60 * 24);
      inactivityRisk = Math.min(daysSince / 14, 1) * 15;
    }

    const riskScore = Math.round(attendanceRisk + mcqRisk + codeRisk + inactivityRisk);
    const riskTier = riskScore < 35 ? "On Track" : riskScore < 65 ? "Watch" : "At Risk";

    res.json({
      success: true,
      student: {
        name: student.name,
        email: student.email,
        className: student.className,
        regNo: student.regNo,
        department: student.department,
        totalDays,
        daysMissed,
        attendedDays,
        totalAttempts: submissions.length
      },
      performance: {
        attendancePct: totalDays > 0 ? Math.round(attendanceRate * 100) : null,
        avgMcqScore: avgMcqScore == null ? null : Number(avgMcqScore.toFixed(1)),
        totalSubmissions: submissions.length,
        passedCode,
        codePassPct: codePassRate == null ? null : Math.round(codePassRate * 100),
        lastSubmissionAt
      },
      risk: {
        riskScore,
        riskTier,
        factors: {
          attendanceRisk: Math.round(attendanceRisk),
          mcqRisk: Math.round(mcqRisk),
          codeRisk: Math.round(codeRisk),
          inactivityRisk: Math.round(inactivityRisk)
        }
      },
      submissions: submissions.map(sub => ({
        submittedAt: sub.createdAt,
        mcqScore: sub.mcqScore,
        codeStatus: sub.codeStatus,
        language: sub.language,
        codeOutput: sub.codeOutput,
        challenge: sub.challengeId ? {
          id: sub.challengeId._id?.toString(),
          date: sub.challengeId.date,
          department: sub.challengeId.department,
          title: sub.challengeId.codingProblem?.title || "Daily Challenge"
        } : null
      }))
    });
  } catch (err) {
    console.error("Student review error:", err);
    res.status(500).json({ error: "Failed to fetch student review." });
  }
});

// ========== SERVER START ==========
const PORT = process.env.PORT || 3001;
const server = app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

server.on("error", err => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use.`);
    console.error("Run with another port, for example:");
    console.error("  $env:PORT=3002; node server.js");
    process.exit(1);
  }

  throw err;
});
