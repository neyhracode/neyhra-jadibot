// Vercel serverless function entry (web/api/index.js).
// Semua route /api/*, /auth/*, /webhook/* masuk ke sini lewat rewrite vercel.json.
import app from '../app.js';

export default async function handler(req, res) {
    // Vercel Node runtime kompatibel dengan API Express (req/res Node asli).
    return app(req, res);
}
