const { Pool } = require('pg');

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be configured');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.CLOUDFLARE_WORKER === 'true' || process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PGPOOL_MAX || 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

async function initDb(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(254) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','seller','admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS seller_requests (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      business_name VARCHAR(100) NOT NULL,
      province VARCHAR(60) NOT NULL,
      city VARCHAR(60) NOT NULL,
      phone VARCHAR(25) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      reviewed_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS seller_requests_one_pending_per_user ON seller_requests(user_id) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS products (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      category VARCHAR(80) NOT NULL,
      price BIGINT NOT NULL CHECK(price>0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0),
      seller_id BIGINT NOT NULL REFERENCES users(id),
      approved BOOLEAN NOT NULL DEFAULT false,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id),
      total_amount BIGINT NOT NULL CHECK(total_amount>0),
      currency VARCHAR(3) NOT NULL DEFAULT 'IRT',
      status VARCHAR(30) NOT NULL DEFAULT 'pending_payment',
      reserved_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS reserved_until TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id BIGINT REFERENCES products(id),
      seller_id BIGINT NOT NULL REFERENCES users(id),
      product_name VARCHAR(160) NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity>0),
      unit_price BIGINT NOT NULL CHECK(unit_price>0)
    );
    CREATE TABLE IF NOT EXISTS payout_requests (
      id BIGSERIAL PRIMARY KEY,
      seller_id BIGINT NOT NULL REFERENCES users(id),
      amount BIGINT NOT NULL CHECK(amount>0),
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      provider_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      processed_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS payment_attempts (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(id),
      provider VARCHAR(30) NOT NULL DEFAULT 'zarinpal',
      authority VARCHAR(64) NOT NULL UNIQUE,
      amount_toman BIGINT NOT NULL CHECK(amount_toman>0),
      amount_rial BIGINT NOT NULL CHECK(amount_rial>0),
      status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed')),
      ref_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      verified_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_one_pending_per_order
      ON payment_attempts(order_id) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders(user_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS products_approved_idx ON products(approved,active);
  `);
}
module.exports={pool,initDb};
