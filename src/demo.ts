import {pool} from "./db";
import { hashPassword } from "./auth";

export const DEMO_PASSWORD = 'demo-password-1';

async function ensureUser(email : string , role : string){
    await pool.query(
        `INSERT INTO users(email , password_hash , role) VALUES ($1,$2,$3)
        ON CONFLICT (email) DO NOTHING`,
        [email , hashPassword(DEMO_PASSWORD) , role],
    );
    const found = await pool.query('SELECT id FROM users WHERE email = $1' , 
        [email],
    );
    return Number(found.rows[0].id);

}
async function ensureAccount(userId : number , name : string){
    const found = await pool.query(
        'SELECT id FROM accounts WHERE user_id = $1 AND owner_name = $2',
        [userId , name],
    );
    if(found.rows.length > 0){
        return Number(found.rows[0].id);
    }
    const created = await pool.query(
        'INSERT INTO accounts (owner_name , user_id) VALUES ($1 , $2) RETURNING id',
        [name , userId],
    );
    return Number(created.rows[0].id);
}
export async function ensureDemoData(){
    const customerId = await ensureUser('demo-customer@example.com' , 'customer');
    await ensureUser('demo-reviewer@example.com' , 'reviewer');
    const current = await ensureAccount(customerId , 'Demo current');
    await ensureAccount(customerId , 'Demo Savings');


    await pool.query(
        `WITH t AS (
        INSERT INTO transfers (idempotency_key) VALUES ('demo-fund')
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING id)
        INSERT INTO journal_entries(transfer_id , account_id , direction , amount_minor)
        SELECT t.id , (SELECT id FROM accounts WHERE owner_name = 'Treasury') , 'DEBIT' , 1000000 FROM t
        UNION ALL 
        SELECT t.id , $1::int , 'CREDIT' , 1000000 FROM t`,
        [current],
    );
    console.log('demo data ready');
}