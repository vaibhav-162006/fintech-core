import app from "./app";
import { ensureDemoData } from "./demo";

const port = Number(process.env.PORT ?? 4000);
async function start(){
    if(process.env.DEMO_SEED === '1'){
        await ensureDemoData();
    }
    app.listen(port , ()=> {
        console.log('API running on http://localhost:' + port);
    });
}
start().catch((error) => {
    console.error(error);
    process.exitCode = 1;

});