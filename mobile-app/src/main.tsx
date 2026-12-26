import { StrictMode, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser';
import QRCode from 'qrcode';
import { createApi, type Me, type PersonalMonth, type Workspace } from '@ams/api-client';
import './style.css';

const api = createApi(() => null, '', 'mobile');
const reader = new BrowserQRCodeReader();
const errorText = (value: unknown) => value instanceof Error ? value.message : 'Please try again.';
const monthKey = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-01`;
function academyMonth(timezone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}-01`;
}
function Brand({ light = false }: { light?: boolean }) {
  return <div className={`brand${light ? ' light' : ''}`}><span className="brand-mark" aria-hidden="true"><i /><i /></span><span><strong>Rally<span>One</span></strong><small>Academy check-in</small></span></div>;
}
function App() {
  const [me, setMe] = useState<Me>(); const [workspace, setWorkspace] = useState<Workspace>();
  const [month, setMonth] = useState(() => monthKey(new Date())); const [attendance, setAttendance] = useState<PersonalMonth>();
  const [checking, setChecking] = useState(true); const [busy, setBusy] = useState(false); const [changing, setChanging] = useState(false); const [notice, setNotice] = useState('');
  const [memberImage, setMemberImage] = useState(''); const [codeExpires, setCodeExpires] = useState('');
  const [scanOpen, setScanOpen] = useState(false); const [cameraError, setCameraError] = useState('');
  const [scanResult, setScanResult] = useState<Awaited<ReturnType<typeof api.scanMember>>>();
  const video = useRef<HTMLVideoElement>(null); const controls = useRef<IScannerControls | undefined>(undefined); const scanButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLElement>(null); const closeButton = useRef<HTMLButtonElement>(null);
  const scanPending = useRef(false); const lastScan = useRef({ code: '', at: 0 });

  async function load() {
    try { const value = await api.mobileMe(); setMe(value); setWorkspace(value.workspaces[0]); if (value.workspaces[0]) setMonth(academyMonth(value.workspaces[0].academy.timezone)); setNotice(''); }
    catch (error) { setMe(undefined); setWorkspace(undefined); if ((error as { status?: number }).status !== 401) setNotice(errorText(error)); }
    finally { setChecking(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!workspace || me?.passwordChangeRequired) return;
    let active = true; setAttendance(undefined);
    const refresh = () => void api.personalAttendance(workspace.academy.id, month).then(value => { if (active) setAttendance(value); }).catch(error => { if (active) setNotice(errorText(error)); });
    refresh(); const timer = window.setInterval(refresh, 30_000); window.addEventListener('focus', refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [workspace?.academy.id, me?.passwordChangeRequired, month, scanResult]);
  useEffect(() => {
    if (!workspace || me?.passwordChangeRequired) return;
    let active = true;
    async function refreshCode() {
      try {
        const value = await api.memberCheckInCode(workspace!.academy.id);
        const image = await QRCode.toDataURL(value.code, { width: 300, margin: 2 });
        if (active) { setMemberImage(image); setCodeExpires(value.expiresAt); }
      } catch (error) { if (active) setNotice(errorText(error)); }
    }
    void refreshCode(); const timer = window.setInterval(() => void refreshCode(), 4 * 60_000); window.addEventListener('focus', refreshCode);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refreshCode); };
  }, [workspace?.academy.id, me?.passwordChangeRequired]);
  useEffect(() => {
    if (!scanOpen || scanResult) return;
    let cancelled = false; setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) { setCameraError('Camera unavailable. Select a QR image instead.'); return; }
    void reader.decodeFromVideoDevice(undefined, video.current!, found => {
      if (found && !cancelled) void scan(found.getText());
    }).then(device => { if (cancelled) device.stop(); else controls.current = device; })
      .catch(error => { if (!cancelled) setCameraError(`Camera unavailable: ${errorText(error)} Select a QR image instead.`); });
    return () => { cancelled = true; controls.current?.stop(); controls.current = undefined; };
  }, [scanOpen, scanResult]);
  useEffect(() => {
    if (!scanOpen) return;
    requestAnimationFrame(() => closeButton.current?.focus());
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeScan();
      if (event.key !== 'Tab' || !sheet.current) return;
      const focusable = Array.from(sheet.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href]'));
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [scanOpen]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setNotice('');
    const data = new FormData(event.currentTarget);
    try { await api.mobileSignIn({ username: String(data.get('username')), password: String(data.get('password')) }); await load(); }
    catch (error) { setNotice(errorText(error)); } finally { setBusy(false); }
  }
  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setNotice('');
    const data = new FormData(event.currentTarget);
    if (data.get('newPassword') !== data.get('confirmPassword')) { setNotice('Passwords do not match.'); setBusy(false); return; }
    try { if (me?.passwordChangeRequired) await api.mobileChangePassword(String(data.get('newPassword'))); else await api.mobileUpdatePassword({ currentPassword: String(data.get('currentPassword')), newPassword: String(data.get('newPassword')) }); setChanging(false); await load(); }
    catch (error) { setNotice(errorText(error)); } finally { setBusy(false); }
  }
  async function signOut() {
    try { await api.mobileSignOut(); closeScan(); setMe(undefined); setWorkspace(undefined); setAttendance(undefined); setMemberImage(''); }
    catch (error) { setNotice(`Could not sign out: ${errorText(error)}`); }
  }
  async function scan(raw: string) {
    if (!workspace || scanPending.current) return;
    const code = raw.trim();
    if (lastScan.current.code === code && Date.now() - lastScan.current.at < 2000) return;
    lastScan.current = { code, at: Date.now() };
    if (!/^rallyone-member:[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(code)) { setNotice('This is not a RallyOne member code.'); return; }
    scanPending.current = true; setNotice('');
    try {
      const value = await api.scanMember(workspace.academy.id, code);
      controls.current?.stop(); setScanResult(value); navigator.vibrate?.(20);
    } catch (error) { setNotice(errorText(error)); }
    finally { scanPending.current = false; }
  }
  async function selectImage(file?: File) {
    if (!file) return; const url = URL.createObjectURL(file);
    try { await scan((await reader.decodeFromImageUrl(url)).getText()); }
    catch { setNotice('Could not read a QR code from this image.'); }
    finally { URL.revokeObjectURL(url); }
  }
  function closeScan() {
    controls.current?.stop(); controls.current = undefined; setScanOpen(false); setScanResult(undefined); setNotice('');
    requestAnimationFrame(() => scanButton.current?.focus());
  }

  if (checking) return <main className="loading"><Brand /><p>Preparing your dashboard…</p></main>;
  if (!me || me.passwordChangeRequired || changing) return <main className="auth-page"><section className="auth-visual" aria-label="RallyOne check-in"><Brand light /><div className="auth-message"><span className="eyebrow">Academy attendance</span><h1>Every session starts here.</h1><p>See your progress and show your code at the academy.</p></div><div className="court-art" aria-hidden="true"><span className="court-line" /><span className="court-net" /><span className="ball" /></div><p className="auth-quote">Less admin. More time playing.</p></section><section className="auth-panel"><form className="auth-card" onSubmit={me ? changePassword : signIn}><div className="mobile-brand"><Brand /></div><div><span className="eyebrow green">Welcome to RallyOne</span><h2>{me ? me.passwordChangeRequired ? 'Choose a new password' : 'Change password' : 'Sign in to your academy'}</h2><p>{me ? me.passwordChangeRequired ? 'Change your temporary password to continue.' : 'Enter your current password to change it.' : 'Use the credentials shared by your academy.'}</p></div>{me && !me.passwordChangeRequired && <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" minLength={12} required /></label>}{!me && <label>Username<input name="username" autoComplete="username" minLength={3} required autoFocus /></label>}<label>{me ? 'New password' : 'Password'}<input name={me ? 'newPassword' : 'password'} type="password" autoComplete={me ? 'new-password' : 'current-password'} minLength={me ? 12 : undefined} required /></label>{me && <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} required /></label>}<button className="primary full" disabled={busy}>{busy ? 'Please wait…' : me ? me.passwordChangeRequired ? 'Set password' : 'Change password' : 'Sign in'}</button>{me && <button className="text-button" type="button" onClick={() => me.passwordChangeRequired ? void signOut() : setChanging(false)}>{me.passwordChangeRequired ? 'Sign out' : 'Cancel'}</button>}{notice && <p className="form-error" role="alert">{notice}</p>}</form></section></main>;
  if (!workspace) return <main className="simple-page"><Brand /><section className="content-card"><h1>Account unavailable</h1><p>Ask your academy administrator to link your profile.</p><button className="secondary" onClick={() => void signOut()}>Sign out</button></section></main>;

  const staff = !workspace.membership.roles.includes('ATHLETE'); const admin = workspace.membership.roles.includes('ADMIN');
  const first = new Date(`${month}T12:00:00`); const offset = (first.getDay() + 6) % 7;
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: offset + count }, (_, index) => index - offset + 1);
  const dayMap = new Map(attendance?.days.map(day => [day.localDate, day]));
  const lastCheckIn = attendance?.days.filter(day => day.checkedAt).at(-1);
  const label = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  function changeMonth(offset: number) { const next = new Date(first); next.setMonth(next.getMonth() + offset); setMonth(monthKey(next)); }
  return <div className="app-shell"><header className="topbar"><Brand /><div><button className="text-button" onClick={() => setChanging(true)}>Change password</button><button className="text-button" onClick={() => void signOut()}>Sign out</button></div></header><main className="page-content dashboard"><div className="page-heading"><span className="eyebrow green">{workspace.academy.name}</span><h1>Hello, {me.name.split(' ')[0]}.</h1><p>Your attendance at a glance.</p></div><section className={`content-card attendance-card${scanResult ? ' attendance-updated' : ''}`} aria-label="Monthly attendance"><div><span className="eyebrow green">{label}</span><h2>Attendance</h2><p>{attendance ? `${attendance.present} of ${attendance.eligible} eligible ${staff ? 'workdays' : 'days'} attended` : 'Loading attendance…'}</p>{lastCheckIn?.checkedAt && <p>Last check-in: {lastCheckIn.localDate} at {new Date(lastCheckIn.checkedAt).toLocaleTimeString(undefined, { timeZone: workspace.academy.timezone, hour: "numeric", minute: "2-digit" })}</p>}</div><strong>{attendance ? attendance.rate === null ? '—' : `${attendance.rate}%` : '…'}</strong></section><section className="content-card calendar-card"><div className="calendar-heading"><div><span className="eyebrow green">Your history</span><h2>{label}</h2></div><div className="month-actions"><button className="secondary" aria-label="Previous month" onClick={() => changeMonth(-1)}>‹</button><button className="secondary" aria-label="Next month" onClick={() => changeMonth(1)} disabled={month >= academyMonth(workspace.academy.timezone)}>›</button></div></div><div className="calendar-grid" role="grid" aria-label={`${label} attendance calendar`}>{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => <b key={day} role="columnheader">{day}</b>)}{days.map((number, index) => { const key = `${month.slice(0, 8)}${String(number).padStart(2, '0')}`; const day = dayMap.get(key); return number < 1 ? <span key={index} /> : <div key={key} className={`calendar-day ${day?.status.toLowerCase() || ''}`} aria-label={`${key}: ${day ? `${day.present} present, ${day.eligible} eligible, ${day.excused} excused; ${day.items.join(', ')}` : 'no attendance expected'}`}><span>{number}</span>{day && <i aria-hidden="true" />}</div>; })}</div><div className="calendar-legend"><span><i className="present" /> Present</span><span><i className="absent" /> Missed</span><span><i className="excused" /> Excused</span></div>{attendance && attendance.eligible === 0 && <p className="empty-copy">No eligible {staff ? 'workdays' : 'days'} this month.</p>}</section><section className="content-card member-code-card"><div className="section-heading"><h2>Your check-in code</h2><p>Show this code to the academy scanner when you arrive.</p></div>{memberImage ? <img src={memberImage} alt="Your RallyOne member QR code" /> : <p>Preparing your code…</p>}{codeExpires && <p>Refreshes automatically · valid until {new Date(codeExpires).toLocaleTimeString()}</p>}<button className="secondary" onClick={() => { setMemberImage(''); void api.memberCheckInCode(workspace.academy.id).then(async value => { setMemberImage(await QRCode.toDataURL(value.code, { width: 300, margin: 2 })); setCodeExpires(value.expiresAt); }).catch(error => setNotice(errorText(error))); }}>Refresh code</button></section>{notice && <p className="form-error" role="alert">{notice}</p>}</main>{admin && <button ref={scanButton} className="scan-fab" onClick={() => { setScanResult(undefined); setScanOpen(true); setNotice(''); }} aria-label="Check in: open academy scanner"><span aria-hidden="true">⌗</span><small>Check in</small></button>}{scanOpen && <div className="sheet-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) closeScan(); }}><section ref={sheet} className="scan-sheet" role="dialog" aria-modal="true" aria-label="Academy check-in scanner"><div className="sheet-heading"><h2>{scanResult ? 'Attendance recorded' : 'Scan a member code'}</h2><button ref={closeButton} className="text-button" onClick={closeScan} aria-label="Close scanner">Close</button></div>{scanResult ? <div className="success-state" role="status" aria-live="polite"><span className="success-halo"><svg viewBox="0 0 80 80" aria-hidden="true"><path d="M19 41l14 14 29-31" /></svg></span><strong>{scanResult.name} is present</strong><p>Checked in at {new Date(scanResult.checkedAt).toLocaleTimeString(undefined, { timeZone: workspace.academy.timezone, hour: 'numeric', minute: '2-digit' })} on {scanResult.localDate}.</p><button className="primary full" onClick={() => { setScanResult(undefined); setNotice(''); }}>Scan next member</button></div> : <><div className="camera-frame"><video ref={video} muted playsInline aria-label="Camera preview" /><span className="camera-guide" aria-hidden="true" /></div>{cameraError && <p className="camera-error">{cameraError}</p>}<label className="secondary image-pick">Select QR image<input type="file" accept="image/*" onChange={event => void selectImage(event.target.files?.[0])} /></label><p className="scan-help">Point this academy device at a member's code.</p></>}{notice && <p className="form-error" role="alert" aria-live="assertive">{notice}</p>}</section></div>}</div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
