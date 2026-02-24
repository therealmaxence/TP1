const express = require('express');
const session = require('express-session');
const RedisStore = require('connect-redis').default;
const { createClient } = require('redis');
const mysql = require('mysql2/promise');
require('dotenv').config();

const app = express();
const port = 3000;

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));

// Redis Client
const redisClient = createClient({
    url: `redis://${process.env.REDIS_HOST || 'localhost'}:6379`
});

redisClient.on('error', (err) => console.log('Redis Client Error', err));

(async () => {
    await redisClient.connect();
    console.log('Connected to Redis');
})();

// Session Configuration
app.use(session({
    store: new RedisStore({ client: redisClient }),
    secret: process.env.SESSION_SECRET || 'supersecret',
    resave: false,
    saveUninitialized: false
}));

// MySQL Connection Pool
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || 'root',
    database: process.env.DB_NAME || 'mysql',
    connectionLimit: 10
});

// Routes
app.get('/', (req, res) => {
    if (req.session.user) {
        return res.redirect('/dashboard');
    }
    res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
    const { username, password, mode } = req.body;
    const rateLimitKey = `login_limit:${username}:${mode}`;

    try {
        let limitData = await redisClient.hGetAll(rateLimitKey);

        if (!limitData || Object.keys(limitData).length === 0) {
            // First attempt
            const now = Math.floor(Date.now() / 1000);
            await redisClient.hSet(rateLimitKey, {
                count: '1',
                first_attempt: now.toString()
            });
            await redisClient.expire(rateLimitKey, 600);
        } else {
            // Subsequent attempts
            const currentCount = await redisClient.hIncrBy(rateLimitKey, 'count', 1);
            if (currentCount > 10) {
                const ttl = await redisClient.ttl(rateLimitKey);
                const minutesLeft = Math.ceil(ttl / 60);
                return res.render('login', {
                    error: `Too many login attempts for ${mode} mode. Please try again in ${minutesLeft} minutes.`
                });
            }
        }

        const [rows] = await pool.query('SELECT * FROM users WHERE username = ? AND password = ?', [username, password]);

        if (rows.length > 0) {
            req.session.user = {
                id: rows[0].id,
                username: rows[0].username,
                email: rows[0].email,
                mode: mode
            };
            return res.redirect('/dashboard');
        } else {
            // Create user if not exists
            const [result] = await pool.query('INSERT INTO users (username, password, email) VALUES (?, ?, ?)', [username, password, `${username}@example.com`]);
            req.session.user = {
                id: result.insertId,
                username,
                email: `${username}@example.com`,
                mode: mode
            };
            return res.redirect('/dashboard');
        }

    } catch (err) {
        console.error(err);
        res.render('login', { error: 'Database error' });
    }
});

app.get('/dashboard', async (req, res) => {
    if (!req.session.user) {
        return res.redirect('/');
    }

    const rateLimitKey = `login_limit:${req.session.user.username}:${req.session.user.mode}`;
    let stats = { count: 0, firstLogin: 'N/A', mode: req.session.user.mode };

    try {
        const limitData = await redisClient.hGetAll(rateLimitKey);
        if (limitData && limitData.count) {
            stats.count = limitData.count;
            if (limitData.first_attempt) {
                const date = new Date(parseInt(limitData.first_attempt) * 1000);
                stats.firstLogin = date.toLocaleString();
            }
        }
    } catch (err) {
        console.error('Error fetching stats from Redis:', err);
    }

    res.render('dashboard', {
        user: req.session.user,
        sessionId: req.sessionID,
        stats: stats
    });

});


app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
});

app.listen(port, () => {
    console.log(`App listening at http://localhost:${port}`);
});
