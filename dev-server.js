// Development lokal: jalankan app Express biasa (Vercel tidak memakai ini).
// `npm run dev` di folder web/. Membaca web/.env (salin dari .env.example).
import 'dotenv/config';

const { default: app } = await import('./app.js');

const PORT = Number(process.env.WEB_PORT || 8080);
app.listen(PORT, () => console.log(`[web:dev] listening on :${PORT}`));
