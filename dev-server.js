// Development lokal: jalankan app Express biasa (Vercel tidak memakai ini).
// `npm run web` di folder web/ memakai file ini. Produksi = Vercel function.
import app from './app.js';

const PORT = Number(process.env.WEB_PORT || 8080);
app.listen(PORT, () => console.log(`[web:dev] listening on :${PORT}`));
