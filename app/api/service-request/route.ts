import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import { isEmail, capString } from "@/lib/security/validate";
import { recordWebsiteLead } from "@/lib/inbox/record-website-lead";
export async function POST(req:Request){
 if(!(await checkRateLimit(req,"POST:/api/service-request",10))) return NextResponse.json({error:"Too many requests. Please try again later."},{status:429});
 const body=await req.json().catch(()=>null); if(!body||typeof body!=="object") return NextResponse.json({error:"Invalid request."},{status:400});
 if(typeof body.hp==="string"&&body.hp.trim()) return NextResponse.json({ok:true,tracking_id:"received"});
 // reCAPTCHA v3 (action "service_request"); see /api/contact.
 const captcha=await verifyPublicCaptcha({token:body.recaptchaToken??body.captchaToken,expectedAction:"service_request",remoteip:getClientIp(req)});
 if(!captcha.ok) return NextResponse.json({error:captcha.error},{status:captcha.status});
 const name=capString(body.name,200), email=(capString(body.email,254)||"").trim().toLowerCase(), service=capString(body.service,200), description=capString(body.description,5000);
 const type=["commercial","individual","government"].includes(body.requester_type)?body.requester_type:"commercial";
 const GOV=["Federal agency","State","County","City / Municipality","School district","Public authority / utility","Military installation","Other"];
 const govEntityType=type==="government"&&GOV.includes(body.gov_entity_type)?body.gov_entity_type:null;
 const govEntityName=type==="government"?capString(body.gov_entity_name,200):null;
 const solicitation=type==="government"?capString(body.solicitation_number,100):null;
 const company=type==="commercial"?capString(body.company,200):govEntityName;
 if(!name||!email||!isEmail(email)||!service||!description) return NextResponse.json({error:"Name, valid email, service, and description are required."},{status:400});
 if(type==="commercial"&&!company) return NextResponse.json({error:"Company is required."},{status:400});
 if(type==="government"&&(!govEntityType||!govEntityName)) return NextResponse.json({error:"Select the type of government entity and enter the agency / entity name."},{status:400});
 const phone=capString(body.phone,50), location=capString(body.location,200), timeline=capString(body.timeline,100);
 const preferredContact=["Email","Phone","Either"].includes(body.preferred_contact)?body.preferred_contact:"Email";
 // No budget is collected on the public form: price is set later in a written quote after scope review.
 const supabase=createServiceClient() as any;
 const {data:org}=await supabase.from("organizations").select("id").order("created_at",{ascending:true}).limit(1).maybeSingle();
 const tracking=`REQ-${new Date().getFullYear()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;
 const {data:inserted,error}=await supabase.from("service_requests").insert({
  org_id:org?.id??null, submitted_by:null, client_id:null, requester_email:email,
  title:`${service} request — ${company||name}`, description, status:"pending", tracking_id:tracking,
  gov_type:type==="government"?"government":"commercial", gov_entity_type:govEntityType, gov_entity_name:govEntityName, solicitation_number:solicitation,
  form_data:{requester_type:type,name,company,gov_entity_type:govEntityType,gov_entity_name:govEntityName,solicitation_number:solicitation,phone,preferred_contact:preferredContact,service,location,timeline,source:"public-request-service",account_offered:true}}).select("id").single();
 if(error){console.error("[service-request]",error.message);return NextResponse.json({error:"Could not save your request. Please call 302-468-7119."},{status:500});}
 await recordWebsiteLead(supabase,{name,email,phone,company,service,
  subject:`Service request ${tracking} (${type})`,
  message:`${service}\nType: ${type}${govEntityType?`\nGovernment entity: ${govEntityType} — ${govEntityName}`:""}${solicitation?`\nSolicitation: ${solicitation}`:""}${type==="commercial"&&company?`\nCompany: ${company}`:""}${location?`\nLocation: ${location}`:""}${timeline?`\nTimeline: ${timeline}`:""}${preferredContact?`\nPreferred contact: ${preferredContact}`:""}\n\n${description}\n\nTracking: ${tracking}. No account required; client was offered signup to track.`,
  sourcePage:"/request-service",crmSource:"service-request",serviceInterest:service,
  serviceRequestId:inserted?.id??null,tracking});
 return NextResponse.json({ok:true,tracking_id:tracking});
}
