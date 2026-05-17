const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 10000;
const DB_PATH = path.join(__dirname, 'db.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Global memory cache of database state
let dbInMemory = null;
let pool = null;

// Initialize PostgreSQL pool if connection string is provided
if (process.env.DATABASE_URL) {
    pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: false }
    });
    console.log("PostgreSQL pool initialized with connection string.");
}

// Fallback: Read DB from local file
function getLocalDBFallback() {
    try {
        if (!fs.existsSync(DB_PATH)) {
            const defaultDB = { users: [], products: [], bookings: [], reviews: [], stats: { foodSaved: 100, peopleHelped: 50, partners: 1 } };
            fs.writeFileSync(DB_PATH, JSON.stringify(defaultDB, null, 2), 'utf8');
            return defaultDB;
        }
        const data = fs.readFileSync(DB_PATH, 'utf8');
        return JSON.parse(data);
    } catch (e) {
        console.error("Error reading local fallback database:", e);
        return { users: [], products: [], bookings: [], reviews: [], stats: { foodSaved: 100, peopleHelped: 50, partners: 1 } };
    }
}

// Helper to read database (Synchronous & instant!)
function readDB() {
    if (dbInMemory) {
        return dbInMemory;
    }
    // If not initialized yet, block read from local file
    dbInMemory = getLocalDBFallback();
    return dbInMemory;
}

// Helper to write database (Async background writes for cloud, sync for local dev)
function writeDB(data) {
    dbInMemory = data;
    
    // 1. Local disk fallback
    try {
        fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error("Error writing to local backup file:", e);
    }

    // 2. PostgreSQL persistence if available
    if (pool) {
        pool.query('INSERT INTO bereke_store (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['db', JSON.stringify(data)])
            .then(() => console.log("Database successfully synced to cloud PostgreSQL database"))
            .catch(err => console.error("Cloud PostgreSQL sync failed:", err));
    }
    
    return true;
}

// Async Database Startup initialization
async function initDB() {
    if (pool) {
        try {
            console.log("Initializing cloud database...");
            await pool.query(`
                CREATE TABLE IF NOT EXISTS bereke_store (
                    key VARCHAR(50) PRIMARY KEY,
                    value JSONB
                )
            `);
            
            const res = await pool.query('SELECT value FROM bereke_store WHERE key = $1', ['db']);
            if (res.rows.length === 0) {
                const initialData = getLocalDBFallback();
                await pool.query('INSERT INTO bereke_store (key, value) VALUES ($1, $2)', ['db', JSON.stringify(initialData)]);
                dbInMemory = initialData;
                console.log("No existing cloud data found. Initialized cloud database with db.json template.");
            } else {
                dbInMemory = res.rows[0].value;
                console.log("Cloud database successfully fetched and cached into memory.");
            }
        } catch (err) {
            console.error("Error connecting or initializing cloud database, falling back to local file:", err);
            dbInMemory = getLocalDBFallback();
        }
    } else {
        dbInMemory = getLocalDBFallback();
        console.log("Using standard local file system for storage.");
    }
}

// API: Get complete database (Public/Client)
app.get('/api/db', (req, res) => {
    res.json(readDB());
});

// API: User Registration
app.post('/api/register', (req, res) => {
    const { email, password, name, role, address } = req.body;
    
    if (!email || !password || !name || !role) {
        return res.status(400).json({ error: "Толық мәліметтерді енгізіңіз" });
    }

    const db = readDB();
    const userExists = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());

    if (userExists) {
        return res.status(400).json({ error: "Бұл электрондық пошта тіркелген!" });
    }

    const newUser = {
        email: email.toLowerCase(),
        password,
        name,
        role, // 'business' or 'recipient'
        verified: role === 'recipient', // recipients are auto-verified, businesses need admin verification
        address: address || "Алматы қ."
    };

    db.users.push(newUser);
    
    if (role === 'business') {
        db.stats.partners += 1; // Increment business partners stat
    }

    writeDB(db);
    res.status(201).json({ message: "Тіркелу сәтті аяқталды!", user: newUser });
});

// API: User Login
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    
    if (!email || !password) {
        return res.status(400).json({ error: "Логин мен құпия сөзді енгізіңіз" });
    }

    const db = readDB();
    const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase() && u.password === password);

    if (!user) {
        return res.status(401).json({ error: "Қате логин немесе құпия сөз!" });
    }

    res.json({ message: "Қош келдіңіз!", user });
});

// API: Add New Product (Business Only)
app.post('/api/products', (req, res) => {
    const { title, vendor, expiry, price, quantity, address, time, imgUrl, desc, lat, lng } = req.body;
    
    if (!title || !vendor || !expiry || !price || !quantity || !address || !time) {
        return res.status(400).json({ error: "Барлық өнім өрістерін толтырыңыз" });
    }

    const db = readDB();
    
    // Create random lat/lng around Almaty center if not provided
    const randomLat = lat || (43.20 + Math.random() * 0.08);
    const randomLng = lng || (76.85 + Math.random() * 0.12);

    const newProduct = {
        id: "p" + (db.products.length + 1) + "_" + Math.floor(Math.random() * 1000),
        title,
        vendor,
        expiry,
        price,
        quantity: parseInt(quantity, 10),
        address,
        time,
        imgUrl: imgUrl || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400",
        desc: desc || "Берекелі Қадам платформасы серіктесінен ұсынылған балғын тағам өнімі.",
        lat: parseFloat(randomLat),
        lng: parseFloat(randomLng),
        status: "active"
    };

    db.products.unshift(newProduct);
    writeDB(db);
    res.status(201).json({ message: "Өнім сәтті қосылды!", product: newProduct });
});

// API: Book a Product (Recipient Only)
app.post('/api/bookings', (req, res) => {
    const { userEmail, productId } = req.body;

    if (!userEmail || !productId) {
        return res.status(400).json({ error: "Мәліметтер жеткіліксіз" });
    }

    const db = readDB();
    const product = db.products.find(p => p.id === productId);

    if (!product) {
        return res.status(404).json({ error: "Өнім табылмады" });
    }

    if (product.quantity <= 0 || product.status !== 'active') {
        return res.status(400).json({ error: "Бұл өнім қазір таусылды немесе брондалды" });
    }

    // Generate random 4 digit confirmation code
    const confirmationCode = Math.floor(1000 + Math.random() * 9000).toString();

    // Reduce product quantity by 1
    product.quantity -= 1;
    if (product.quantity === 0) {
        product.status = "booked";
    }

    const newBooking = {
        id: "b" + (db.bookings.length + 1) + "_" + Math.floor(Math.random() * 1000),
        userEmail: userEmail.toLowerCase(),
        productId,
        productTitle: product.title,
        vendor: product.vendor,
        code: confirmationCode,
        timestamp: new Date().toISOString(),
        status: "active" // active, completed, expired
    };

    db.bookings.unshift(newBooking);
    writeDB(db);
    res.status(201).json({ message: "Брондау сәтті аяқталды!", booking: newBooking });
});

// API: Verify & Complete a Reservation (QR scanner confirmation by Business/Admin)
app.post('/api/bookings/verify', (req, res) => {
    const { code } = req.body;

    if (!code) {
        return res.status(400).json({ error: "Растау кодын енгізіңіз" });
    }

    const db = readDB();
    const booking = db.bookings.find(b => b.code === code.toString() && b.status === "active");

    if (!booking) {
        return res.status(404).json({ error: "Белсенді брондау табылмады немесе код қате!" });
    }

    booking.status = "completed";
    
    // Update live stats
    db.stats.foodSaved += 1;
    db.stats.peopleHelped += 1;

    writeDB(db);
    res.json({ message: "Тағам табыспен берілді! Рақмет сізге!", booking });
});

// API: Add Review
app.post('/api/reviews', (req, res) => {
    const { vendor, userName, rating, comment } = req.body;

    if (!vendor || !userName || !rating) {
        return res.status(400).json({ error: "Пікір өрістерін толықтырыңыз" });
    }

    const db = readDB();
    const newReview = {
        id: "r" + (db.reviews.length + 1) + "_" + Math.floor(Math.random() * 1000),
        vendor,
        userName,
        rating: parseInt(rating, 10),
        comment: comment || "Бәрі тамаша, рақмет!",
        timestamp: new Date().toISOString()
    };

    db.reviews.unshift(newReview);
    writeDB(db);
    res.status(201).json({ message: "Пікір үшін рақмет!", review: newReview });
});

// API: Admin Operations - Verify a partner
app.post('/api/admin/verify-user', (req, res) => {
    const { email } = req.body;
    
    const db = readDB();
    const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());

    if (!user) {
        return res.status(404).json({ error: "Қолданушы табылмады" });
    }

    user.verified = !user.verified; // Toggle verification status
    writeDB(db);
    res.json({ message: `Қолданушы статусы өзгертілді: ${user.verified ? 'Тексерілген' : 'Бұғатталған'}`, user });
});

// API: Admin Operations - Delete a product
app.post('/api/admin/delete-product', (req, res) => {
    const { productId } = req.body;

    const db = readDB();
    const initialLength = db.products.length;
    db.products = db.products.filter(p => p.id !== productId);

    if (db.products.length === initialLength) {
        return res.status(404).json({ error: "Өнім табылмады" });
    }

    writeDB(db);
    res.json({ message: "Өнім платформадан сәтті өшірілді!" });
});

// Catch-all route to serve the frontend SPA
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Server after Database Initialization
initDB().then(() => {
    app.listen(PORT, () => {
        console.log(`Server is running like clockwork on port ${PORT}`);
    });
});
