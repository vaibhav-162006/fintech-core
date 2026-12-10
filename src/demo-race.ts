import { send } from 'vite';
import { pool } from './db';
import { transfer } from './transfer';

const FUNDING = 30000;
const AMOUNT = 3000;
const ATTEMPT = 50;

async function ledgerBalance(accountId : number) {
    const result = await pool.query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE -amount_minor END), 0)AS balance
        FROM journal_entries WHERE account_id = $1`,
        [accountId],
    );
    return Number(result.rows[0].balance);
}
export async function runRace(userId: number){
    const runId = Date.now()+'-'+Math.floor(Math.random() * 1000000);

    const treasury = await pool.query(`SELECT id FROM accounts WHERE owner_name = 'Treasury'`);
    if(treasury.rows.length === 0){
        throw new Error('treasury account missing');
    }
    const treasuryId = Number(treasury.rows[0].id);

    const sender = await pool.query(
        `INSERT INTO accounts (owner_name , user_id) VALUES ('Race demo sender' , $1) RETURNING id `,
        [userId],
    );
    const reciever = await pool.query(
        `INSERT INTO accounts (owner_name , user_id) VALUES ('Race demo reciever ', $1) RETURNING id`,
        [userId],
    );
    const senderId = Number(sender.rows[0].id);
    const recieverId = Number(reciever.rows[0].id);

    await pool.query(
        `WITH t AS (INSERT INTO transfers (idempotency_key) VALUES ($1) RETURNING id)
        INSERT INTO journal_entries (transfer_id , account_id , direction , amount_minor)
        SELECT t.id, $2::int , 'DEBIT' , $4::bigint FROM t
        UNION ALL 
        SELECT t.id , $3::int , 'CREDIT' , $4::bigint FROM t`,
        ['race-fund-' + runId , treasuryId , senderId , FUNDING],
    );

    const started = Date.now();
    const results = await Promise.allSettled(
        Array.from({length : ATTEMPT} , (_ , i) => 
            transfer('race-' + runId + '-' + i ,senderId ,recieverId , AMOUNT),
        ),
    );
    const ms = Date.now() - started;

    let succeeded = 0;
    let refused = 0;
    let otherErrors = 0;
    for(const r of results){
        if(r.status === 'fulfilled'){
            succeeded++;
        } else if((r.reason as Error).message === 'INSUFFECIENT_FUNDS'){
            refused++;
        } else{
            otherErrors++;
        }
    }
    const senderLedger = await ledgerBalance(senderId);
    const recieverLedger = await ledgerBalance(recieverId);
    const stored = await pool.query(
        `SELECT id , balance_minor  FROM accounts WHERE id = ANY($1::int[])`,
        [[senderId , recieverId]],
    );
    let senderStored = 0;
    let recieverStored = 0;
    for(const rows of stored.rows){
        if(Number(rows.id) === senderId) senderStored = Number(rows.balance_minor);
        if(Number(rows.id) === recieverId) recieverStored = Number(rows.balance_minor);
    }
    const checks = [
        { name : 'the sender nevers went negative' , passed: senderLedger >=0 },
        { name : 'exactly the affordable number of payment succeded' , passed: succeeded === FUNDING / AMOUNT},
        { name: 'no unexpected errors' , passed: otherErrors === 0},
        { name: 'money is conserved (sender + reciever = starting balance)' ,passed: senderLedger + recieverLedger === FUNDING },
        { name: 'the stored balances match the ledger' , passed: senderStored === senderLedger && recieverStored === recieverLedger},

    ];
    return{
        attempted: ATTEMPT,
        amountEachMinor: AMOUNT,
        fundingMirror: FUNDING,
        succeeded: succeeded,
        refusedInsuffecientFunds: refused,
        otherErrors: otherErrors,
        senderLedgerBalanceMinor: senderLedger,
        senderStoredBalanceMinor: senderStored,
        recieverLedgerBalanceMinor: recieverLedger,
        milliseconds:ms,
        senderAccountId: senderId,
        recieverAccountId: recieverId,
        checks : checks,
    };
}