import express from "express";
import { pool } from "./db"
import{ transfer , transferInTransiction } from "./transfer";
import { screenTransfer } from "./screen";
import { verifyPassword, signToken } from "./auth";
import { requireAuth , requireRole } from "./guard";
import { runRace } from './demo-race';
import { error } from "node:console";
import { stat } from "node:fs";
import { BADFLAGS } from "node:dns";

const app = express();
app.use(express.json());
app.use(express.static('public'));

app.post('/transfers' ,requireAuth , requireRole('customer'),  async(req,res) => {
    const key = req.header('Idempotency-Key');
    const body = req.body ?? {};
    const fromAccountId = body.fromAccountId;
    const toAccountId = body.toAccountId;
    const amount_minor = body.amount_minor;
     
    if(!key){
        res.status(400).json({
            error : 'idempotency-key header is required'
        })
        return;
    }
    if(!/^[A-Za-z0-9_-]{1,100}$/.test(key)){
        res.status(400).json({
            error: 'Idempotency_Key must be 1 to 100 letters, digit , - or _'
        });
        return;
        }
    if(!Number.isInteger(fromAccountId) || !Number.isInteger(toAccountId)){
        res.status(400).json({
            error : 'fromAccountId and toAccountId must be a whole number'
        })
        return;
    }
    if(!Number.isInteger(amount_minor) || amount_minor <= 0){
        res.status(400).json({
            error : 'amount_minor must be a positive whole number'
        })
        return;
    }
    if(fromAccountId === toAccountId){
        res.status(400).json({
            error: 'cannot transfer to same account'
        })
        return;
    }
    const found = await pool.query(
  'SELECT id FROM accounts WHERE id = ANY($1)',
  [[fromAccountId, toAccountId]],
);
if (found.rows.length !== 2) {
  res.status(404).json({ error: 'account not found' });
  return;
}
const caller = (req as any).caller as {userId : number; role : string};
const ownerRow = await pool.query('SELECT user_id FROM accounts WHERE id = $1' , [fromAccountId]);
if(ownerRow.rows.length === 0 || Number(ownerRow.rows[0].user_id !== Number(caller.userId))){
    res.status(403).json({
        error: "NOT_YOUR_ACCOUNT"
    });
    return;
}
const verdict = await screenTransfer(key , fromAccountId , toAccountId ,amount_minor);
     if(verdict.action === 'DECLINE'){
        res.status(403).json({
            error : 'TRANSFER_DECLINED'
        });
        return;

     }

     if(verdict.action === 'HOLD'){
        if(verdict.reviewStatus === 'PENDING_REVIEW'){
   res.status(202).json({
            status : 'PENDING_REVIEW',
            reviewId: verdict.reviewId
        });
        } else if(verdict.reviewStatus === 'REJECTED'){
            res.status(403).json({
                error: "TRANSFER_DECLINED"
            });
        } else if (verdict.reviewStatus === 'FAILED'){
            res.status(402).json({
                error : "INSUFFICIENT_FUNDS"
            });
        } else {
            console.error('unexpected review status' , verdict.reviewStatus);
            res.status(500).json({
                error : "Internal Error"
            })

        }
     
        return;
     }

    try{
        const result = await transfer(key , fromAccountId , toAccountId , amount_minor);
        const status = result.replayed ? 200 : 201;
        res.status(status).json(result);
    }
    catch (error) {
    const message = (error as Error).message;

    if (message === 'INSUFFICIENT_FUNDS') {
        res.status(422).json({ error: 'INSUFFICIENT_FUNDS' });
        return;
    }

    console.error(error);
    res.status(500).json({ error: 'internal error' });
}

})


app.get('/reviews' , requireAuth , requireRole('reviewer'),async(req, res) => {
    const result = await pool.query(
        `SELECT r.id, r.idempotency_key, r.from_account_id,r.to_account_id,
        r.amount_minor , r.created_at , d.score , d.reasons
        FROM reviews r
        LEFT JOIN risk_decision d ON d.id = r.decision_id
        WHERE r.status = 'PENDING_REVIEW'
        ORDER BY r.created_at ASC , r.id ASC `
    );
    const reviews = result.rows.map((row) => ({
        id: Number(row.id),
        fromAccountId: row.from_account_id,
        toAccountId: row.to_account_id,
        amountMinor: Number(row.amount_minor),
        score : row.score,
        reasons: row.reasons,
        waitingSince : row.created_at,
 
    }));
    res.json({
        reviews: reviews
    })
})

app.post('/reviews/:id/approve' ,requireAuth , requireRole('reviewer'),async(req,res) => {
    const id = Number(req.params.id);
    if(!Number.isInteger(id)){
        res.status(400).json({
            error : 'review id must be a whole number'
        });
        return;
    }
    const client = await pool.connect();
    try{
        await client.query('BEGIN');

        const found = await client.query(
            `SELECT id, idempotency_key , from_account_id , to_account_id, amount_minor , status 
            FROM reviews WHERE id = $1 FOR UPDATE`,
            [id],

        );
        if(found.rows.length === 0){
            await client.query('ROLLBACK');
            res.status(404).json({
                error : 'Review not found'
            });
            return;
        }
        const review = found.rows[0];

        if(review.status !== 'PENDING_REVIEW'){
            await client.query('ROLLBACK');
            res.status(409).json({
                error : "REVIEW ALREADY_DECIDED" , status : review.status
            });
            return;
        }
        const sender = await client.query('SELECT user_id FROM accounts WHERE id = $1' , [review.from_account_id]);
        const caller = (req as any).caller as {userId : number};
        if(sender.rows[0] && Number(sender.rows[0].user_id) === Number(caller.userId)){
            await client.query('ROLLBACK');
            res.status(403).json({error : 'CANNOT_APPROVE_OWN_PAYMENT'});
            return;
        }
        await client.query('SAVEPOINT attempts');
        try{
            const moved = await transferInTransiction(
                client,
                review.idempotency_key,
                review.from_account_id,
                review.to_account_id,
                Number(review.amount_minor),
            );
            await client.query(
                `UPDATE reviews SET status = 'COMPLETED' , resolved_at = now() WHERE id =$1`,
                [id],
            );
            await client.query('COMMIT');
            res.status(200).json({
                status : 'COMPLETED',
                transferId : moved.transferId,
            });
            return;

        } catch (error){
            if((error as Error).message === 'INSUFFECIENT_FUNDS'){
                await client.query('ROLLBACK to SAVEPOINT attempt');
                await client.query(
                    `UPDATE reviews
                        SET status = 'FAILED' , failure_reason = 'INSUFFECIENT_FUNDS' , resolved_at = now()
                        WHERE id = $1`,
                    [id],
                );
                await client.query('COMMIT');
                res.status(422).json({
                    status : 'FAILED',
                    reason : 'INSUFFECIENT_FUNDS'
                });
                return;
            }
            throw error;

        }
    } catch (error){
        await client.query('ROLLBACK');
        console.error(error);
        res.status(500).json({
            error : "INTERNAL ERROR"
        });
    } finally{
        client.release();
    }

});

app.post('/reviews/:id/reject' , requireAuth , requireRole('reviewer') ,async(req,res) =>{
    const id = Number(req.params.id);
    if(!Number.isInteger(id)){
        res.status(409).json({
            error : "review id must be a whole number"
        });
        return;
    }
    const body = req.body ?? {};
    const note = typeof body.reason === 'string' ? body.reason.trim() : '';
    if(note === ''){
        res.status(400).json({
            error : "a reason is required"
        });
        return;
    }
    const decidedBy = String(((req as any).caller as {userId : number}).userId);
    const client = await pool.connect();
    try{
        await client.query('BEGIN');

        const found = await client.query(
            `SELECT id , status FROM reviews WHERE id = $1 FOR UPDATE `,
            [id],
        );
        if(found.rows.length === 0){
            await client.query('ROLLBACK');
            res.status(404).json({
                error : "review not found"
            });
            return;
        } 
        if(found.rows[0].status !== 'PENDING_REVIEW'){
            await client.query('ROLLBACK');
            res.status(409).json({
                error : 'REVIEW_ALREADY_DECIDED', status: found.rows[0].status
            });
            return;
        }
        await client.query(
            `UPDATE reviews
            SET status = 'REJECTED' , decision_note = $2 , decided_by = $3 , resolved_at = now()
            WHERE id = $1`,
            [id,note ,decidedBy],
        );
        await client.query('COMMIT');
        res.status(200).json({
            status : 'REJECTED'
        });

    } catch(error){
        await client.query('ROLLBACK');
        console.error(error);
        res.status(500).json({
            error : 'Internal Error'
        })
    } finally {
        client.release();
    }

})

app.post('/auth/login' , async(req,res) => {
    const body = req.body ?? {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if(email === ''|| password === ''){
        res.status(400).json({
            error : 'email and password is required'
        })
        return;
    }
    const found = await pool.query(
        `SELECT id , password_hash , role FROM users WHERE email = $1`,
        [email],
    );
    const user = found.rows[0];

    if(!user || !verifyPassword(password , user.password_hash)){
        res.status(401).json({
            error : "INVALID_CREDENTIAL"
        });
        return;
    }
    res.json({
        token : signToken({id: user.id , role: user.role})
    });
});

app.get('/me/accounts' , requireAuth , async(req,res) => {
    const caller = (req as any).caller as {userId: number};
    const result = await pool.query(
        'SELECT id , owner_name , balance_minor FROM accounts WHERE user_id = $1 ORDER BY id',
        [caller.userId],

    );
    res.json({
        accounts : result.rows.map((r) => ({
            id: Number(r.id),
            name : r.owner_name,
            balanceMinor: Number(r.balance_minor),
        })),
    });
});
app.get('/accounts/:id/balance' , requireAuth , async(req ,res) => {
    const id = Number(req.params.id);
    if(!Number.isInteger(id)){
        res.status(400).json({
            error: 'account id must be whole number'
        });
        return;
    }
    const caller = (req as any).caller as {userId : number; role : string};
    const found = await pool.query(
        'SELECT id,owner_name, user_id , balance_minor FROM accounts WHERE id = $1',
        [id],
    );
    if(found.rows.length === 0){
        res.status(404).json({
            error : 'account not found'
        });
        return;
    }
    const account = found.rows[0];
    if(caller.role !== 'reviewer' && account.user_id !== caller.userId){
        res.status(403).json({
            error : 'NOT_YOUR_ACCOUNT'
        });
        return;
    }
    res.json({
        accountId: id,
        owner : account.owner_name,
        balanceMinor: Number(account.balance_minor)
    });
});

app.get('/me/ledger', requireAuth, async(req, res) => {
    const caller = (req as any).caller as {userId: number};
    
    const mine = await pool.query(
        'SELECT id FROM accounts WHERE user_id = $1',
        [caller.userId]
    );
    const accountIds = mine.rows.map((r) => Number(r.id));
    if(accountIds.length === 0){
        res.json({ entries: [] });
        return;
    }
    const result = await pool.query(`SELECT je.id , je.transfer_id , je.account_id, je.direction, je.created_at, je.amount_minor,
        (je.account_id = ANY($1::int[]))AS mine
        FROM journal_entries je
        WHERE je.transfer_id IN(
        SELECT DISTINCT transfer_id FROM journal_entries
        WHERE account_id = ANY($1::int[])
        ORDER BY transfer_id LIMIT 200)
        ORDER BY je.created_at DESC, je.id DESC`,
        [accountIds],
    );
    res.json({
        entries: result.rows.map((r) => ({
            id: Number(r.id),
            transferId : r.transfer_id,
            accountId : Number(r.account_id),
            direction : r.direction,
            amountMinor : Number(r.amount_minor),
            createdAt : r.created_at,
            mine: r.mine,
        })),
    });
    
});
app.use((error: any , req : any , res : any , next: any) => {
    if(error && error.type === 'entry.parse.failed'){
        res.status(400).json({
            error : 'request body is not valid JSON'
        });
        return;
    }
    console.error(error);
    res.status(500).json({
        error : 'internal error'
    });
});
const lastRace = new Map<number, number>();

app.post(
  '/demo/race',
  (req, res, next) => {
    if (process.env.DEMO_SEED !== '1') {
      res.status(404).json({ error: 'not found' });
      return;
    }
    next();
  },
  requireAuth,
  requireRole('customer'),
  async (req, res) => {
    const caller = (req as any).caller as { userId: number };
    const now = Date.now();
    if (now - (lastRace.get(caller.userId) ?? 0) < 10000) {
      res.status(429).json({ error: 'TRY_AGAIN_LATER' });
      return;
    }
    lastRace.set(caller.userId, now);

    try {
      res.json(await runRace(caller.userId));
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'internal error' });
    }
  },
);

export default app;