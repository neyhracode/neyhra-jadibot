# NeyhraBot — Web

Web backend + halaman statis (landing, login Google, dashboard user, **halaman admin**). Folder ini **mandiri** dan di-deploy ke **Vercel** dengan *Root Directory* `web`. Ia memanggil bot service (folder `../bot`, di Pterodactyl) lewat HTTP bertanda tangan HMAC.

## Struktur

```
web/
├── api/index.js        # Vercel function entry (tanpa app.listen)
├── app.js              # Express: OAuth Google, cookie+CSRF, /api/*, order manual, admin
├── dev-server.js       # development lokal (membaca web/.env)
├── lib/
│   ├── mongo.js        # MongoClient global reuse (Atlas), index unik + TTL
│   ├── store.js        # collection users / bots / orders / oauth_states / rate_buckets
│   ├── payment.js      # kode order, pesan WhatsApp, link wa.me (murni, dites)
│   ├── admin-auth.js   # hash scrypt + cek login admin dari env (murni, dites)
│   ├── bot-client.js   # klien ke bot: signed auth, timeout 8s, retry GET
│   └── bot-crypto.js   # dekripsi link pairing/QR dari bot
├── public/             # index.html, login.html, dashboard.html, admin.html, 404.html
│                       # + aset brand: favicon.svg/.ico, icon.svg, apple-touch-icon.png,
│                       #   icon-192/512(.maskable).png, og-image.png (1200x630), site.webmanifest
├── scripts/            # hash-password.mjs, migrate-sqlite-to-mongo.mjs (opsional)
├── test/               # node --test (fake Mongo + bot palsu, tanpa jaringan)
├── .env.example
├── vercel.json
└── package.json
```

## Jalankan lokal

```bash
cd web
npm install
cp .env.example .env     # isi minimal INTERNAL_KEY, SESSION_SECRET, MONGODB_URI, ADMIN_*, ADMIN_WA_NUMBER
echo "WEB_DEV_INSECURE_COOKIE=1" >> .env
npm run dev              # http://localhost:8080   (admin: http://localhost:8080/admin)
npm test
```

## Pembayaran manual via WhatsApp

Tidak ada payment gateway dan tidak ada webhook. Alurnya:

1. User buka tab **Paket** → **Beli Jadibot Pro** → pilih bot → **Buat pesanan**.
2. Web membuat order `pending` dengan kode unik (`NB-XXXXXX`) dan menampilkan tombol **Chat admin via WhatsApp**. Tombol membuka `wa.me/<ADMIN_WA_NUMBER>` dengan pesan yang sudah terisi:

   ```
   Halo Admin NeyhraBot, saya mau beli paket.

   *Kode Order:* NB-7K2QXM
   *Paket:* Jadibot Pro (30 hari)
   *Bot:* Bot Kelas 12 (6281234567890)
   *Email Akun:* budi@gmail.com
   *Nominal:* Rp10.000

   Saya akan kirim bukti pembayaran di chat ini.
   ```
3. User mengirim pesan itu + bukti transfer. Admin memeriksa pembayaran di WhatsApp.
4. Admin buka `/admin`, cari kodenya di tab **Menunggu**, klik **ACC**. Web memasang paket di bot service (`PUT /plan` + restart) dan order menjadi **Disetujui**. Atau **Tolak** (dengan alasan opsional yang tampil ke user).

Detail perilaku:

- Satu order `pending` per bot+paket: klik berulang memakai order yang sama. Maksimal 5 order `pending` per user.
- Masa aktif 30 hari. Kalau bot masih punya Pro yang belum habis, perpanjangan **menyambung** dari tanggal habis. Tanggal dihitung sekali saat ACC dan disimpan di order, jadi mengulang aktivasi tidak menggeser tanggal.
- ACC kondisional (`pending → approved`), aman dari dua admin yang klik bersamaan. Kalau bot service sedang mati saat ACC, order tetap tersimpan, API membalas 502, dan tombol **Coba lagi** di `/admin` mengulang aktivasi. Order yang belum terpasang diberi penanda "Belum terpasang".
- Hanya Jadibot Pro yang dipesan dari web. VIP/VVIP/Premium tetap lewat command bot WhatsApp seperti sebelumnya.

## Login admin

Satu akun admin, kredensial dari **environment variable** (tidak ada tabel admin, tidak perlu seed):

| Env | Isi |
|---|---|
| `ADMIN_USERNAME` | nama pengguna admin |
| `ADMIN_PASSWORD_HASH` | hash scrypt — **wajib**. `ADMIN_PASSWORD` polos sudah TIDAK didukung lagi (S-09); tanpa hash, login admin 503. |

Buat hash lalu tempel ke Vercel:

```bash
cd web
npm run hash-password        # ketik password (tersembunyi), salin output "scrypt$..."
```

Keamanan:

- Login dibatasi 8 percobaan per 15 menit per IP (counter di Mongo, lintas instance Vercel). Perbandingan username/password waktu-konstan.
- Sesi admin = cookie `HttpOnly; Secure; SameSite=Lax` bertanda tangan, berlaku 8 jam, **terpisah** dari sesi user biasa (login Google tidak otomatis jadi admin).
- Mengganti `ADMIN_USERNAME` atau password di env langsung menggugurkan semua sesi admin yang sedang aktif.
- Semua POST admin memakai CSRF double-submit. Halaman `/admin` ber-`noindex`.
- Kalau env admin kosong, login admin menjawab 503 dan fitur admin mati.

## Environment variables

Lihat `.env.example`. Wajib: `INTERNAL_KEY` (sama dengan bot), `SESSION_SECRET`, `MONGODB_URI`, `BOT_INTERNAL_URL`, `WEB_BASE_URL`, `GOOGLE_CLIENT_ID/SECRET`, `ADMIN_WA_NUMBER`, `ADMIN_USERNAME` + `ADMIN_PASSWORD_HASH` (hash wajib — password polos tidak didukung, S-09). Opsional: `PAYMENT_INFO` (rekening/e-wallet yang tampil di dialog beli), `MONGODB_DB`, `CRON_SECRET`.

## API (ringkas)

- User: `GET /api/me`, `GET/POST /api/bots`, `GET/DELETE /api/bots/:id`, grup/plugin/leaderboard, `POST /api/pro/checkout` (buat order), `GET /api/orders`, `POST /api/logout`.
- Admin: `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`, `GET /api/admin/orders?status=pending|approved|rejected`, `POST /api/admin/orders/:id/approve`, `POST /api/admin/orders/:id/reject`.
- Login Google OAuth 2.0 + PKCE; state di cookie bertanda tangan + cadangan Mongo TTL.

## Deploy ke Vercel

1. Push repo → Vercel → **Add New Project → Import**.
2. **Root Directory: `web`** (Project Settings → General). Tidak perlu build command.
3. Isi Environment Variables (Production + Preview) sesuai `.env.example`.
4. Domain: Settings → Domains; set `WEB_BASE_URL` sesuai domain.
5. Google Cloud Console → OAuth client → redirect URI `{WEB_BASE_URL}/auth/google/callback`.
6. MongoDB Atlas: Network Access `0.0.0.0/0` (IP Vercel berubah-ubah), user DB berhak minimal, password panjang.
7. Buka `{WEB_BASE_URL}/admin` dan login untuk memastikan kredensial admin terbaca.

## Migrasi data lama (opsional)

Kalau ada `data/web.db` SQLite dari versi lama: `npm i --no-save better-sqlite3`, lalu `MONGODB_URI=... node scripts/migrate-sqlite-to-mongo.mjs`. Hanya `users` dan `bots` yang dipindah; invoice Tripay lama tidak (collection pembayaran sekarang `orders`).
