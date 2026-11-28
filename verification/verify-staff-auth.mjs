import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// In-memory module loader follows the existing verification convention. No generated files.
const urls=new Map();
function moduleURL(filename) {
  const resolved=path.resolve(filename);
  if(urls.has(resolved)) return urls.get(resolved);
  let js=ts.transpileModule(fs.readFileSync(resolved,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
  js=js.replace(/(from\s*|import\s*)(['"])(\.[^'"]+)\2/g,(_,prefix,quote,specifier)=>{
    let dependency=path.resolve(path.dirname(resolved),specifier);
    if(!path.extname(dependency)) dependency+='.ts';
    return prefix+JSON.stringify(moduleURL(dependency));
  });
  const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
  urls.set(resolved,url);return url;
}
const core=await import(moduleURL('src/lib/staff/contracts.ts'));
const setup=await import(moduleURL('src/lib/staff/mfa-setup.ts'));
const auth=await import(moduleURL('src/lib/auth/index.ts'));
const NOW=Date.UTC(2026,10,5,12);
let count=0;const test=async(name,run)=>{await run();count++;console.log('PASS: '+name);};
const roleInput={email:'staff@example.invalid',password:'X'.repeat(18),role:'teacher',next:'/staff'};
await test('Bounded staff input accepted as format only',()=>assert.equal(core.validateStaffInput(roleInput.email,roleInput.password,roleInput.role),true));
for(const [name,email,password,role] of [['missing email','',roleInput.password,'admin'],['invalid email','invalid',roleInput.password,'admin'],['email control','a\nb@example.invalid',roleInput.password,'admin'],['long email','a'.repeat(255),roleInput.password,'admin'],['empty password',roleInput.email,'','admin'],['long password',roleInput.email,'X'.repeat(1025),'admin'],['file input',{},roleInput.password,'admin'],['Student role',roleInput.email,roleInput.password,'student'],['Parent role',roleInput.email,roleInput.password,'parent'],['sixth role',roleInput.email,roleInput.password,'super_admin']])await test('Input rejects '+name,()=>assert.equal(core.validateStaffInput(email,password,role),false));
for(const value of ['https://evil.invalid','//evil.invalid','/staff/../admin/dashboard','/admin/dashboard','/staff?next=bad','/staff#fragment','/staff/%2f%2fevil','javascript:bad','/staff/admin'])await test('Unsafe/wrong-role destination denied: category '+typeof value,()=>assert.equal(core.safeStaffDestination(value,'teacher'),'/staff'));
await test('Only requested protected path allowed',()=>assert.equal(core.safeStaffDestination('/staff/teacher','teacher'),'/staff/teacher'));
function snapshot(role='teacher',superAdmin=false){const profileId='synthetic-profile',sessionId='synthetic-session-reference';const memberships=[{id:'assignment-'+role,profile_id:profileId,role_code:role,membership_status:'active',valid_from:new Date(NOW-1000).toISOString(),valid_until:null,permissions:[...auth.getPermissionCeiling(role)]}];if(superAdmin&&role!=='admin')memberships.push({...memberships[0],id:'admin-assignment',role_code:'admin',permissions:[...auth.getPermissionCeiling('admin')]});return {provider:{profileId,sessionId,expiresAt:NOW+60000,authenticatedAt:NOW-1000,verifiedAt:NOW,assurance:role==='admin'||superAdmin?'aal2':'aal1'},school:{profile:{id:profileId,account_status:'active',credential_reset_required:false,authorization_version:2},memberships,privilege:superAdmin?{profile_id:profileId,tier:'super_admin',privilege_status:'active'}:null,context:{id:sessionId,profile_id:profileId,role_code:role,assignment_id:'assignment-'+role,context_version:3,authorization_version:2,expires_at:new Date(NOW+30000).toISOString(),revoked_at:null}}};}
const resolve=(s,role='teacher')=>core.resolveStaffAuthorization(s.provider,s.school,role,NOW);
for(const role of core.STAFF_ROLES)await test('Trusted synthetic '+role+' context obeys role isolation',()=>{const s=snapshot(role);const r=resolve(s,role);assert.equal(r.kind,'authorized');for(const other of core.STAFF_ROLES)assert.equal(auth.evaluateDashboardAccess(r.context,other,NOW).allowed,other===role);assert.equal(auth.evaluatePermission(r.context,'security.accounts.create',NOW).allowed,role==='admin');});
const mutations=[['unverified provider',s=>s.provider=null],['missing school state',s=>s.school=null],['missing profile',s=>s.school.profile=null],['no membership',s=>s.school.memberships=[]],['wrong role',s=>s.school.memberships[0].role_code='accountant'],['suspended account',s=>s.school.profile.account_status='suspended'],['revoked membership',s=>s.school.memberships[0].membership_status='revoked'],['expired membership',s=>s.school.memberships[0].valid_until=new Date(NOW).toISOString()],['expired provider',s=>s.provider.expiresAt=NOW],['future verification',s=>s.provider.verifiedAt=NOW+1],['reset pending',s=>s.school.profile.credential_reset_required=true],['stale context',s=>s.school.context.authorization_version=1],['revoked context',s=>s.school.context.revoked_at=new Date(NOW).toISOString()],['wrong session',s=>s.school.context.id='other'],['wrong profile',s=>s.school.context.profile_id='other'],['unknown permission',s=>s.school.memberships[0].permissions.push('unknown.permission')],['unknown assurance',s=>s.provider.assurance='fake'],['pending privileged activation',s=>s.school.privilege={profile_id:s.provider.profileId,tier:'super_admin',privilege_status:'pending'}]];
for(const [name,mutate] of mutations)await test('Authorization denies '+name,()=>{const s=snapshot();mutate(s);assert.equal(resolve(s).kind,'denied');});
await test('Missing current context never authorizes',()=>{const s=snapshot();s.school.context=null;assert.equal(resolve(s).kind,'context_required');});
await test('School Admin password-only requires real provider MFA evidence',()=>{const s=snapshot('admin');s.provider.assurance='aal1';assert.equal(resolve(s,'admin').kind,'mfa_required');});
await test('Super Admin still requires active Admin membership',()=>{const s=snapshot('teacher',true);s.school.memberships=s.school.memberships.filter(m=>m.role_code!=='admin');assert.equal(resolve(s).kind,'denied');});
await test('Assumed verified School Admin MFA uses existing permissions without audit bypass',()=>{const s=snapshot('admin');const r=resolve(s,'admin');assert.equal(r.kind,'authorized');assert.equal(auth.evaluateDashboardAccess(r.context,'admin',NOW).allowed,true);assert.equal(auth.evaluateRecordMutation(r.context,{kind:'audit',permission:'fees.write',state:'settled',operation:'delete',integrityVerified:true},NOW).allowed,false);});
function deps(overrides={}){const calls=[];return {calls,value:{enabled:true,configured:true,signIn:async()=>{calls.push('signIn');return true;},resolve:async()=>({kind:'denied'}),activate:async()=>false,factor:async()=>null,...overrides}};}
for(const [name,overrides] of [['disabled local mode',{enabled:false}],['missing config',{configured:false}]])await test('No SDK call with '+name,async()=>{const d=deps(overrides);const r=await core.performStaffLogin(roleInput,d.value);assert.equal(r.phase,'error');assert.deepEqual(d.calls,[]);});
await test('Provider failure is generic',async()=>{const d=deps({signIn:async()=>false});assert.deepEqual(await core.performStaffLogin(roleInput,d.value),{phase:'error',message:core.GENERIC_STAFF_ERROR});});
await test('Cookie/provider exception is generic',async()=>{const d=deps({signIn:async()=>{throw Error('sensitive-cookie-or-provider-detail');}});const r=await core.performStaffLogin(roleInput,d.value);assert.equal(r.message,core.GENERIC_STAFF_ERROR);assert.equal(JSON.stringify(r).includes('sensitive'),false);});
await test('Provider authentication alone does not grant access',async()=>assert.equal((await core.performStaffLogin(roleInput,deps().value)).phase,'error'));
await test('MFA-needed response does not authorize',async()=>{const d=deps({resolve:async()=>({kind:'mfa_required'}),factor:async()=>'synthetic-factor-reference'});assert.equal((await core.performStaffLogin(roleInput,d.value)).phase,'mfa');});
await test('Activation failure denies access',async()=>{const d=deps({resolve:async()=>({kind:'context_required'})});assert.equal((await core.performStaffLogin(roleInput,d.value)).phase,'error');});
await test('Synthetic authorized transition only redirects to allowlist',async()=>{const s=snapshot();const d=deps({resolve:async()=>resolve(s)});const r=await core.performStaffLogin({...roleInput,next:'//evil.invalid'},d.value);assert.equal(r.phase,'authorized');assert.equal(r.destination,'/staff');});
await test('PIN authentication and original role count unchanged',()=>{assert.equal(auth.LIVE_AUTHENTICATION_ENABLED,false);assert.equal(auth.PRIMARY_ROLES.length,5);assert.equal(auth.PRIMARY_ROLES.includes('super_admin'),false);});
// Load actual SDK adapter code with only mocked module boundaries; no SDK imports or requests.
const serverJs=ts.transpileModule(fs.readFileSync('src/lib/staff/server.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText.replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
const requestPolicy=await import(moduleURL('src/lib/staff/request-policy.ts'));
const { accountantExportAuthentication } = await import(moduleURL('src/lib/staff/accountant-export-mfa.ts'));
const serverSource='export function makeServer(createServerSupabaseClient,getSupabasePublicConfiguration,evaluateDashboardAccess,isStaffRole,isStaffUuid,resolveStaffAuthorization,staffRequestsEnabled,cache,accountantExportAuthentication){'+serverJs+';return {loadStaffResolution,getStaffAccess,listStaffSchoolChoices};}';
const {makeServer}=await import('data:text/javascript;base64,'+Buffer.from(serverSource).toString('base64'));
const issuer='https://'+'a'.repeat(20)+'.supabase.co';
const realClock=Date.now();
const schoolId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const profileId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function adapterFixture(role='teacher'){const s=snapshot(role);s.provider.profileId=profileId;s.school.profile.id=profileId;s.school.context.profile_id=profileId;s.school.context.school_id=schoolId;for(const row of s.school.memberships){row.profile_id=profileId;row.school_id=schoolId;}const shift=realClock-NOW;for(const m of s.school.memberships)m.valid_from=new Date(realClock-1000).toISOString();s.school.context.expires_at=new Date(realClock+30000).toISOString();s.school.context.id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';return {school:s.school,claims:{sub:s.provider.profileId,iss:issuer+'/auth/v1',role:'authenticated',aud:'authenticated',session_id:s.school.context.id,exp:Math.floor((realClock+60000)/1000),aal:s.provider.assurance,amr:[{method:'password',timestamp:Math.floor((NOW+shift-1000)/1000)}]},user:{id:s.provider.profileId,email_confirmed_at:new Date(realClock-1000).toISOString()},dbError:false};}
function mockClient(f){return {rpc:async(name)=>({data:name==='staff_session_is_live'?f.sessionLive!==false:name==='current_school_id'?(f.missingSchool?null:schoolId):name==='list_school_memberships'?(f.choices??[]):name==='current_active_role'?(f.activeRole??f.school.context.role_code):null,error:f.dbError?{}:null}),auth:{getClaims:async()=>({data:{claims:f.claims},error:null}),getUser:async()=>({data:{user:f.user},error:null})},from(table){const data=table==='schools'?{id:schoolId,status:'active'}:table==='profiles'?f.school.profile:table==='user_roles'?f.school.memberships:table==='admin_privileges'?f.school.privilege:f.school.context;const q={select(){return q;},eq(){return q;},maybeSingle(){return Promise.resolve({data,error:f.dbError?{}:null});},then(resolve,reject){return Promise.resolve({data,error:f.dbError?{}:null}).then(resolve,reject);}};return q;}};}
const adapter=makeServer(async()=>{throw Error('No real client allowed');},()=>({configured:true,url:issuer}),auth.evaluateDashboardAccess,core.isStaffRole,core.isStaffUuid,core.resolveStaffAuthorization,requestPolicy.staffRequestsEnabled, callback => callback, accountantExportAuthentication);
await test('SDK adapter only constructs context after matching mock claims/user/live rows',async()=>assert.equal((await adapter.loadStaffResolution(mockClient(adapterFixture()),'teacher')).kind,'authorized'));
for(const [name,mutate] of [['wrong issuer',f=>f.claims.iss='https://wrong.invalid'],['unverified email',f=>f.user.email_confirmed_at=null],['subject substitution',f=>f.user.id='other'],['wrong audience',f=>f.claims.aud='other'],['unverified assurance',f=>f.claims.aal='fake'],['password method missing',f=>f.claims.amr=[]],['missing tables/RLS denial',f=>f.dbError=true],['provider session revoked',f=>f.sessionLive=false],['missing selected school',f=>f.missingSchool=true]])await test('SDK adapter denies '+name,async()=>{const f=adapterFixture();mutate(f);assert.equal((await adapter.loadStaffResolution(mockClient(f),'teacher')).kind,'denied');});
for (const [name, change] of [
  ['expired signed token', f => f.claims.exp = 1],
  ['expired context', f => f.school.context.expires_at = new Date(realClock - 1).toISOString()],
  ['revoked membership', f => f.school.memberships[0].membership_status = 'revoked'],
  ['foreign membership', f => f.school.memberships[0].school_id = profileId],
  ['foreign context', f => f.school.context.school_id = profileId],
  ['database role mismatch', f => f.activeRole = 'accountant'],
  ['OTP-only recovery session', f => f.claims.amr = [{ method: 'otp', timestamp: 1 }]],
  ['recovery marker beside password AMR', f => f.claims.amr.push({ method: 'recovery', timestamp: 1 })],
]) await test('Staff adapter denies ' + name, async () => {
  const fixture = adapterFixture();
  change(fixture);
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'teacher')).kind, 'denied');
});
await test('Expired context can require reselection when the server lists a live membership', async () => {
  const fixture = adapterFixture();
  fixture.missingSchool = true;
  fixture.choices = [{ school_id: schoolId, school_name: 'Fixture school', role_code: 'teacher' }];
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'teacher')).kind, 'context_required');
  fixture.sessionLive = false;
  assert.deepEqual(await adapter.listStaffSchoolChoices(mockClient(fixture)), []);
});
await test('Admin needs signed AAL2/TOTP and a currently verified factor', async () => {
  const fixture = adapterFixture('admin');
  fixture.choices = [{ school_id: schoolId, school_name: 'Fixture school', role_code: 'admin' }];
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'admin')).kind, 'mfa_required');
  assert.deepEqual(await adapter.listStaffSchoolChoices(mockClient(fixture)), []);
  fixture.user.factors = [{ status: 'verified', factor_type: 'totp' }];
  fixture.claims.amr.push({ method: 'totp', timestamp: Math.floor((realClock - 500) / 1000) });
  fixture.claims.aal = 'aal1';
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'admin')).kind, 'mfa_required');
  fixture.claims.aal = 'aal2';
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'admin')).kind, 'authorized');
  fixture.user.factors[0].status = 'unverified';
  assert.equal((await adapter.loadStaffResolution(mockClient(fixture), 'admin')).kind, 'mfa_required');
});
await test('Actual protected route boundary denies while feature flag off',async()=>{const old=process.env.STAFF_AUTH_REQUESTS_ENABLED;process.env.STAFF_AUTH_REQUESTS_ENABLED='false';try{assert.equal(await adapter.getStaffAccess(),null);}finally{if(old===undefined)delete process.env.STAFF_AUTH_REQUESTS_ENABLED;else process.env.STAFF_AUTH_REQUESTS_ENABLED=old;}});
// Execute actual Server Action bodies with mocked SDK, configuration, role resolution and redirects.
const actionJs=ts.transpileModule(fs.readFileSync('src/app/login/staff/actions.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText.replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
const actionSource='export function makeActions(redirect,getSupabasePublicConfiguration,staffClient,staffRequestsEnabled,loadStaffResolution,GENERIC_STAFF_ERROR,STAFF_PENDING_MESSAGE,isStaffRole,performStaffLogin,safeStaffDestination,parseTotpSetup,normalizeTotpQr,isTotpSetupSecret){'+actionJs+';return {loginStaff,enrollStaffMfa,verifyStaffMfa,logoutStaff};}';
const {makeActions}=await import('data:text/javascript;base64,'+Buffer.from(actionSource).toString('base64'));
function actions(options={}){const calls=[];const client={auth:{signInWithPassword:async()=>{calls.push('password');return {error:options.providerError?{}:null,data:{user:{id:'fixture-user'}}};},mfa:{listFactors:async()=>({error:null,data:{totp:options.verifiedFactors===false?[]:[{id:'factor-reference',status:'verified'}],all:options.verifiedFactors===false?[]:[{id:'factor-reference',factor_type:'totp',status:'verified'}]}}),enroll:async()=>{calls.push('enroll');return {error:null,data:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',type:'totp',totp:{secret:'ABCDEFGHIJKLMNOP',qr_code:'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="3" height="3" style="fill:black;stroke:none"/></svg>'}}};},challengeAndVerify:async()=>{calls.push('verify');return {error:options.mfaError?{}:null};}},signOut:async()=>{calls.push('signOut');return {error:null};}},rpc:async(name)=>{calls.push(name);return {error:null,data:options.rpcOk!==false};}};let resolutions=0;const api=makeActions(destination=>{const e=new Error('local redirect signal');e.destination=destination;throw e;},()=>({configured:options.configured!==false}),async()=>{calls.push('client');if(options.cookieError)throw Error('private cookie error');return client;},()=>options.enabled!==false,async()=>{resolutions++;return options.resolve?options.resolve(resolutions):{kind:'denied'};},core.GENERIC_STAFF_ERROR,core.STAFF_PENDING_MESSAGE,core.isStaffRole,core.performStaffLogin,core.safeStaffDestination,setup.parseTotpSetup,setup.normalizeTotpQr,setup.isTotpSetupSecret);return {api,calls};}
function form(extra={}){const f=new FormData();for(const [k,v] of Object.entries({...roleInput,...extra}))f.set(k,v);return f;}
await test('Server Action disabled mode performs no hosted calls',async()=>{const a=actions({enabled:false});const r=await a.api.loginStaff(core.INITIAL_STAFF_STATE,form());assert.equal(r.phase,'error');assert.deepEqual(a.calls,[]);});
await test('Server Action missing config performs no hosted calls',async()=>{const a=actions({configured:false});await a.api.loginStaff(core.INITIAL_STAFF_STATE,form());assert.deepEqual(a.calls,[]);});
await test('Server Action SDK password failure remains generic',async()=>{const a=actions({providerError:true});const r=await a.api.loginStaff(core.INITIAL_STAFF_STATE,form());assert.equal(r.message,core.GENERIC_STAFF_ERROR);assert.ok(a.calls.includes('password'));});
await test('Server Action cookie failure denies without details',async()=>{const a=actions({cookieError:true});assert.equal((await a.api.loginStaff(core.INITIAL_STAFF_STATE,form())).message,core.GENERIC_STAFF_ERROR);});
await test('Public enrollment cannot grant privileges without trusted MFA-required membership',async()=>{const a=actions();assert.equal((await a.api.enrollStaffMfa(core.INITIAL_STAFF_STATE,form())).phase,'error');assert.equal(a.calls.includes('enroll'),false);});
await test('Documented mock enrollment QR is encoded from SDK data URI without success grant',async()=>{const a=actions({verifiedFactors:false,resolve:()=>({kind:'mfa_required'})});const r=await a.api.enrollStaffMfa(core.INITIAL_STAFF_STATE,form());assert.equal(r.phase,'mfa');assert.ok(r.qrDataUri.startsWith('data:image/svg+xml;base64,'));assert.equal(Buffer.from(r.qrDataUri.split(',')[1],'base64').toString().startsWith('<svg'),true);assert.equal('context' in r,false);});
await test('MFA factor from another identity is rejected before verification',async()=>{const a=actions({resolve:()=>({kind:'mfa_required'})});const r=await a.api.verifyStaffMfa(core.INITIAL_STAFF_STATE,form({factorId:'other-factor',code:'7'.repeat(6)}));assert.equal(r.phase,'error');assert.equal(a.calls.includes('verify'),false);});
await test('Invalid MFA format never reaches provider',async()=>{const a=actions({resolve:()=>({kind:'mfa_required'})});await a.api.verifyStaffMfa(core.INITIAL_STAFF_STATE,form({factorId:'factor-reference',code:'x'.repeat(6)}));assert.deepEqual(a.calls,[]);});
await test('Provider MFA failure requests another code and does not authorize',async()=>{const a=actions({resolve:()=>({kind:'mfa_required'}),mfaError:true});const r=await a.api.verifyStaffMfa(core.INITIAL_STAFF_STATE,form({factorId:'factor-reference',code:'7'.repeat(6)}));assert.equal(r.phase,'mfa');assert.match(r.message,/Invalid authenticator code/);});
await test('Mock successful MFA still cannot skip current authorization',async()=>{const a=actions({resolve:n=>({kind:n===1?'mfa_required':'denied'})});const r=await a.api.verifyStaffMfa(core.INITIAL_STAFF_STATE,form({factorId:'factor-reference',code:'7'.repeat(6)}));assert.equal(r.phase,'error');});
await test('Mock fully authorized MFA redirects only to protected allowlist',async()=>{const s=snapshot();const a=actions({resolve:n=>n===1?{kind:'mfa_required'}:resolve(s)});await assert.rejects(a.api.verifyStaffMfa(core.INITIAL_STAFF_STATE,form({factorId:'factor-reference',code:'7'.repeat(6),next:'//evil.invalid'})),e=>e.destination==='/staff');});
await test('Logout revokes app context before native local signout',async()=>{const a=actions();await assert.rejects(a.api.logoutStaff(),e=>e.destination==='/login/staff');assert.ok(a.calls.indexOf('revoke_staff_context')<a.calls.indexOf('signOut'));});
await test('Failed context revocation does not claim completed logout',async()=>{const a=actions({rpcOk:false});await assert.rejects(a.api.logoutStaff(),e=>e.destination==='/login/staff?notice=unavailable');assert.equal(a.calls.includes('signOut'),true);});
await test('No public signup or password reset code path',()=>{assert.equal(/\.signUp\s*\(|resetPasswordForEmail\s*\(/.test(actionJs),false);});

await test('Existing verified factor is challenged without creating another',async()=>{const a=actions({resolve:()=>({kind:'mfa_required'})});const r=await a.api.enrollStaffMfa(core.INITIAL_STAFF_STATE,form());assert.equal(r.phase,'mfa');assert.equal(r.factorId,'factor-reference');assert.equal(a.calls.includes('enroll'),false);assert.equal(a.calls.includes('consume_staff_mfa_enrollment_approval'),false);});
await test('Native TOTP setup does not call the retired enrollment approval RPC',async()=>{const a=actions({verifiedFactors:false,rpcOk:false,resolve:()=>({kind:'mfa_required'})});assert.equal((await a.api.enrollStaffMfa(core.INITIAL_STAFF_STATE,form())).phase,'mfa');assert.equal(a.calls.includes('enroll'),true);assert.equal(a.calls.includes('consume_staff_mfa_enrollment_approval'),false);});
console.log('PASS: '+count+' Step 14 staff security groups. Mocked SDK/DB evidence only; no users, credentials, sessions, hosted requests or SQL execution.');
