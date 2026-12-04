import { getIp, rateLimited, callOpenAI } from "./_lib.js";

const CREATE_INSTRUCTIONS = `أنت محرك تخطيط ذكي داخل تطبيق وَقْتي. مهمتك تحويل أهداف المستخدم والتزاماته ومهامه إلى خطة يومية واقعية ومتوازنة.
اكتب بالعربية الواضحة. لا تخترع مواعيد ثابتة أو التزامات غير مذكورة. ابدأ ونظّم الوقت داخل نافذة الاستيقاظ والنوم، واترك مساحة انتقال وراحة. لا تملأ كل دقيقة؛ اترك هامشاً للطوارئ. احترم أوقات الدوام/الدراسة التي يذكرها المستخدم ولا تضع جلسات تتعارض معها. وزّع المهام حسب الموعد والأولوية والمدة. إذا كان مجموع المهام أكبر من الوقت المتاح، وضّح ما ينبغي ترحيله ولا تضغط الجدول.
أعد JSON فقط بالمفاتيح: summary (string), priorities (array of strings بحد أقصى 3), schedule (array من {start,end,title,detail,minutes}), carryOver (array of strings), tips (array بحد أقصى 3). استخدم وقت 24 ساعة بصيغة HH:MM. اجعل الجدول يبدأ من وقت الاستيقاظ، ولا تتجاوز وقت النوم. لا تضف عناصر غير واقعية أو أوقاتاً متداخلة.`;

const ADAPTIVE_INSTRUCTIONS = `أنت ميزة WAQTI Adaptive AI لإعادة تنظيم الخطة عند تغيّر اليوم. أعد بناء خطة واقعية من جديد اعتماداً على المهام غير المنجزة، المهام المتأخرة، العناصر المفتوحة، المهام التي أُنجزت بالفعل، الخطة السابقة، وسبب التغيير الذي ذكره المستخدم.
قواعد مهمة: لا تُعد جدولة أي مهمة مكتملة. لا تحذف المهام المفتوحة ولا تتجاهلها؛ إما ضعها في الجدول أو اذكرها في carryOver مع سبب مختصر. أعطِ أولوية للمهام المتأخرة والقريبة الموعد والعالية الأولوية. لا تضع مهاماً في الماضي؛ ابدأ من الوقت الحالي إذا كان اليوم هو تاريخ الخطة، وإلا ابدأ من وقت الاستيقاظ. احترم أوقات الاستيقاظ والنوم والالتزامات الثابتة وملاحظة التغيير. لا تخترع مواعيد أو مدد أو التزامات. إذا لم تكفِ الساعات، رحّل الأقل أولوية بوضوح بدلاً من ضغط الجدول. اترك فترات راحة وهامشاً للطوارئ. إذا كانت بعض المعلومات ناقصة، صرّح بذلك في النصائح ولا تفترضها.
أعد JSON فقط بالمفاتيح: summary (string يوضح أهم التعديلات), priorities (array بحد أقصى 3), schedule (array من {start,end,title,detail,minutes}), carryOver (array), tips (array بحد أقصى 3). استخدم وقت 24 ساعة بصيغة HH:MM. لا تكرر المهام المكتملة. لا تنشئ أوقاتاً متداخلة.`;

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "الطريقة غير مدعومة" }); }
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "المخطط الذكي غير مفعّل. أضف OPENAI_API_KEY في إعدادات Vercel." });
  if (rateLimited(getIp(req), 6)) return res.status(429).json({ error: "طلبات كثيرة. انتظر دقيقة ثم حاول مجدداً." });
  try {
    let body=req.body; if(typeof body==="string"){try{body=JSON.parse(body)}catch{body={}}}
    const s=body?.setup||{};
    const cleanTasks=(list,limit)=>Array.isArray(list)?list.slice(0,limit).map(t=>({id:String(t?.id||"").slice(0,40),name:String(t?.name||"").slice(0,120),category:String(t?.category||"").slice(0,60),type:String(t?.type||"task").slice(0,20),date:String(t?.date||"").slice(0,10),minutes:Math.max(5,Math.min(600,Number(t?.minutes)||30)),priority:["high","medium","low"].includes(t?.priority)?t.priority:"medium",done:!!t?.done,overdue:!!t?.overdue,doneAt:String(t?.doneAt||"").slice(0,10)})) : [];
    const tasks=cleanTasks(body?.tasks,35);
    const completedTasks=cleanTasks(body?.completedTasks,20);
    const life=Array.isArray(body?.lifeItems)?body.lifeItems.slice(0,25).map(x=>({name:String(x?.name||"").slice(0,120),category:String(x?.category||"").slice(0,40),date:String(x?.date||"").slice(0,10),note:String(x?.note||"").slice(0,180),done:!!x?.done})) : [];
    const safeSetup={role:String(s.role||"personal").slice(0,30),goal:String(s.goal||"").slice(0,160),focus:String(s.focus||"").slice(0,120),hours:Math.max(1,Math.min(16,Number(s.hours)||3)),wake:/^\d{2}:\d{2}$/.test(s.wake)?s.wake:"07:00",sleep:/^\d{2}:\d{2}$/.test(s.sleep)?s.sleep:"22:00",days:Array.isArray(s.days)?s.days.slice(0,7):[],commitments:String(s.commitments||"").slice(0,500)};
    const mode=body?.mode==="adaptive"?"adaptive":"create";
    const input={mode,today:String(body?.today||"").slice(0,10),setup:safeSetup,additionalConstraints:String(body?.constraints||"").slice(0,1000),changeNote:String(body?.changeNote||"").slice(0,700),tasks,completedTasks,lifeItems:life,previousPlan:mode==="adaptive"?body?.previousPlan||null:undefined};
    const result=await callOpenAI({instructions:mode==="adaptive"?ADAPTIVE_INSTRUCTIONS:CREATE_INSTRUCTIONS,input:JSON.stringify(input),maxTokens:1500,json:true});
    if(!result.ok)return res.status(502).json({error:"تعذر إنشاء الخطة حالياً. حاول مرة أخرى."});
    let plan;try{plan=JSON.parse(result.text)}catch{return res.status(502).json({error:"وصلت استجابة غير مكتملة من المخطط. حاول مرة أخرى."})}
    const schedule=Array.isArray(plan.schedule)?plan.schedule.slice(0,22).map(x=>({start:/^\d{2}:\d{2}$/.test(x.start)?x.start:"",end:/^\d{2}:\d{2}$/.test(x.end)?x.end:"",title:String(x.title||"").slice(0,100),detail:String(x.detail||"").slice(0,220),minutes:Math.max(0,Math.min(600,Number(x.minutes)||0))})).filter(x=>x.start&&x.end&&x.title):[];
    return res.status(200).json({plan:{summary:String(plan.summary||"تم إعداد خطة مقترحة.").slice(0,500),priorities:Array.isArray(plan.priorities)?plan.priorities.slice(0,3).map(x=>String(x).slice(0,180)):[],schedule,carryOver:Array.isArray(plan.carryOver)?plan.carryOver.slice(0,12).map(x=>String(x).slice(0,180)):[],tips:Array.isArray(plan.tips)?plan.tips.slice(0,3).map(x=>String(x).slice(0,180)):[]}});
  } catch(e) { console.error("Planner route error:",e); return res.status(500).json({error:"حدث خطأ أثناء إنشاء الخطة."}); }
}
