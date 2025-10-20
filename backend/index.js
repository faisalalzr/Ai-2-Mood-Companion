
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const OpenAI = require('openai');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

app.post('/api/ask', async (req, res) => {
  const { message, history } = req.body;

  if (!message) return res.status(400).json({ error: 'Message is required' });

  try {
    const context = history?.map(h => `${h.type === 'user' ? 'User' : 'AI'}: ${h.text}`).join('\n') || '';
    const prompt = `${context}\nUser: ${message}\nAI:`;

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
    });

    const reply = completion.choices[0].message.content;
    res.json({ reply });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'AI request failed' });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));


const nodemailer = require('nodemailer');
const cron = require('node-cron');
const util = require('util');

dotenv.config();


app.use(cors());
app.use(express.json());

let SETTINGS = null;
let scheduledTasks = [];


async function summarizeChat(history) {
  if (!history || history.length === 0) return "No conversation or mood data available.";

  const messages = history.map(h => {
    if (h.type === 'user') return `User: ${h.text}`;
    if (h.type === 'ai') return `AI: ${h.text}`;
    if (h.type === 'mood') return `Mood: ${h.score}${h.note ? ` (Note: ${h.note})` : ''}`;
    return '';
  }).join('\n');

  const prompt = `
You are a helpful assistant. Summarize the following conversation and mood entries
into a short, professional summary for a psychiatrist. Include key concerns, mood trends, and any notable notes.
Keep it concise (3-5 sentences):

${messages}
`;

  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: prompt }],
  });

  return completion.choices[0].message.content.trim();
}


const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : 465,
  secure: process.env.SMTP_SECURE === 'true', // true for 465
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});




let transporterPromise = (async () => {
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {

    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : 465,
      secure: process.env.SMTP_SECURE === 'true', // true for 465
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    return { transporter: t, ethereal: false };
  } else {
    console.warn('No SMTP configured — creating Ethereal test account for dev.');
    const testAccount = await nodemailer.createTestAccount();
    const t = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 465,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass,
      },
    });
    return { transporter: t, ethereal: true, etherealAccount: testAccount };
  }
})();

(async () => {
  try {
    const { transporter, ethereal } = await transporterPromise;
    transporter.verify((err, success) => {
      if (err) {
        console.error('SMTP verify failed:', err.message || err);
      } else {
        console.log('SMTP transporter verified. Ethereal:', !!ethereal);
      }
    });
  } catch (err) {
    console.error('Error creating transporter:', err);
  }
})();



app.get('/api/health', (req, res) => res.json({ ok: true }));


app.post('/api/settings', (req, res) => {
  SETTINGS = req.body;
  console.log('Settings saved (in-memory).');
  res.json({ ok: true });
});



app.get('/api/scheduled', (req, res) => {
  res.json({ ok: true, count: scheduledTasks.length, tasks: scheduledTasks.map(s => ({ medName: s.medName, time: s.time, cronExpr: s.cronExpr })) });
});

app.post('/api/trigger-reminder', async (req, res) => {
  try {
    const { medName, time } = req.body || {};
    if (!medName) return res.status(400).json({ error: 'medName required' });
    const med = (SETTINGS?.meds || []).find(m => m.name === medName);
    if (!med) return res.status(404).json({ error: 'med not found' });
    const userEmail = SETTINGS.user?.email;
    if (!userEmail) return res.status(400).json({ error: 'user email missing' });

    const { transporter } = await transporterPromise;
    const info = await transporter.sendMail({
      from: process.env.FROM_EMAIL || 'no-reply@example.com',
      to: userEmail,
      subject: `Pill reminder: ${med.name}`,
      text: `Test reminder for ${med.name} ${time || ''}`,
    });
    const previewUrl = nodemailer.getTestMessageUrl(info);
    res.json({ ok: true, messageId: info.messageId, previewUrl });
  } catch (err) {
    console.error('trigger-reminder error', err);
    res.status(500).json({ error: err.message || err });
  }
});


app.post('/api/send-summary', async (req, res) => {
  try {
    const { settings, history } = req.body;

    
    const summaryText = await summarizeChat(history);

    
    let info = await transporter.sendMail({
      from: process.env.FROM_EMAIL,
      to: settings.doctor.email,
      subject: `Patient Summary: ${settings.user.name}`,
      text: summaryText,
    });

    // 3️⃣ Optional: send to user
    if (settings.user.email) {
      await transporter.sendMail({
        from: process.env.FROM_EMAIL,
        to: settings.user.email,
        subject: `Your mental health summary`,
        text: `Hello ${settings.user.name},\n\nHere is a summary of your recent check-ins:\n\n${summaryText}`,
      });
    }

    res.json({ ok: true, summary: summaryText, messageId: info.messageId });
  } catch (err) {
    console.error("send-summary error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});


const DEFAULT_TIMEZONE = process.env.SCHEDULE_TZ || null; // e.g., "Asia/Amman"

app.post('/api/schedule-reminders', async (req, res) => {
  try {
    if (!SETTINGS) return res.status(400).json({ error: 'No settings saved' });

   
    scheduledTasks.forEach(s => s.task && s.task.stop && s.task.stop());
    scheduledTasks = [];

    const userEmail = SETTINGS.user && SETTINGS.user.email;
    if (!userEmail) return res.status(400).json({ error: 'User email missing in settings' });

    const created = [];

    (SETTINGS.meds || []).forEach(med => {
      (med.times || []).forEach(timeStr => {
        if (!timeStr || typeof timeStr !== 'string') {
          console.warn('Skipping invalid time for med', med.name, timeStr);
          return;
        }

        const parts = timeStr.split(':').map(p => p.trim());
        if (parts.length !== 2) {
          console.warn('Invalid time format, skipping:', timeStr);
          return;
        }

        const hour = parseInt(parts[0], 10);
        const minute = parseInt(parts[1], 10);
        if (Number.isNaN(hour) || Number.isNaN(minute)) {
          console.warn('Invalid hour/minute, skipping:', timeStr);
          return;
        }
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
          console.warn('Out of range time, skipping:', timeStr);
          return;
        }

        const cronExpr = `${minute} ${hour} * * *`; // every day at HH:MM

        const task = cron.schedule(cronExpr, async () => {
          console.log(`[reminder] firing for ${med.name} at ${timeStr} (cron ${cronExpr}) - server time: ${new Date().toString()}`);
          try {
            const { transporter } = await transporterPromise;
            const subject = `Pill reminder: ${med.name}${med.dose ? ' — ' + med.dose : ''}`;
            const text = `Hi ${SETTINGS.user?.name || ''},\n\nThis is a reminder to take your medication:\n\n${med.name} ${med.dose ? `— ${med.dose}` : ''}\nScheduled time: ${timeStr}\n\n— Mental Health Companion (prototype)`;

            const info = await transporter.sendMail({
              from: process.env.FROM_EMAIL || 'no-reply@example.com',
              to: userEmail,
              subject,
              text,
            });

            console.log('[reminder] sent', med.name, timeStr, 'msgId=', info.messageId);
            const previewUrl = nodemailer.getTestMessageUrl(info);
            if (previewUrl) console.log('[reminder] previewUrl=', previewUrl);
          } catch (err) {
            console.error('[reminder] send failed:', err && (err.message || err));
          }
        }, {
          scheduled: true,
          timezone: DEFAULT_TIMEZONE || undefined,
        });

        scheduledTasks.push({ medName: med.name, time: timeStr, cronExpr, task });
        created.push({ med: med.name, time: timeStr, cronExpr });
        console.log('Scheduled', med.name, timeStr, '->', cronExpr, 'tz=', DEFAULT_TIMEZONE || 'server-local');
      });
    });

    res.json({ ok: true, scheduled: created.length, details: created });
  } catch (err) {
    console.error('schedule-reminders error', err && (err.message || err));
    res.status(500).json({ error: err && (err.message || err) || 'Failed to schedule reminders' });
  }
});



app.listen(PORT, () => {
  console.log(`Backend listening on port ${PORT}`);
});

app.post('/api/test-email', async (req, res) => {
  try {
    const { to } = req.body || {};
    const { transporter } = await transporterPromise;
    const info = await transporter.sendMail({
      from: process.env.FROM_EMAIL || 'no-reply@example.com',
      to: to || (process.env.DEV_TEST_TO || 'test@example.com'),
      subject: 'Test email from Mental Health Companion (prototype)',
      text: 'This is a test email sent to verify SMTP settings.',
    });
    const previewUrl = nodemailer.getTestMessageUrl(info) || null;
    console.log('Test email sent:', info.messageId, 'previewUrl:', previewUrl);
    res.json({ ok: true, messageId: info.messageId, previewUrl });
  } catch (err) {
    console.error('test-email error', err);
    res.status(500).json({ error: err.message || 'Failed to send test email' });
  }
});
