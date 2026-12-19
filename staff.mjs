import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { fail } from './store.mjs'

const DAY = 24 * 3600000
const roles = ['manager','inventory','fulfillment','sales']
const permissions = {
  owner:['catalog','inventory','orders','delivery','wholesale','audit','accounts'],
  manager:['catalog','inventory','orders','delivery','wholesale','audit'],
  inventory:['inventory'],
  fulfillment:['orders','delivery'],
  sales:['wholesale'],
}
const assignable = permissions.owner.filter(permission=>permission!=='accounts')
const displayName = value => typeof value==='string' && value.trim() && value.length<=100 ? value.trim() : null
const loginName = value => typeof value==='string' && /^[a-z0-9_.-]{3,48}$/i.test(value) ? value.toLowerCase() : null
const hash = value => createHash('sha256').update(value).digest('hex')
const salt = () => randomBytes(16).toString('hex')
const digest = (value,key) => scryptSync(value,key,64)
const validPassword = value => typeof value==='string' && value.length>=14 && value.length<=128

export function staffAccounts(db, {initialUser='owner', initialPassword, clock=Date.now, demo=false}={}) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS staff_users (id INTEGER PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','manager','inventory','fulfillment','sales')),salt TEXT NOT NULL,password TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,temporary INTEGER NOT NULL DEFAULT 0);" +
    'CREATE TABLE IF NOT EXISTS staff_sessions (token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES staff_users(id),expires INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS staff_sessions_user ON staff_sessions(user_id);'
  )
  const run = (sql,...args)=>db.prepare(sql).run(...args)
  const one = (sql,...args)=>db.prepare(sql).get(...args)
  function audit(kind,id,actor,details={}) {
    run('INSERT INTO events(at,kind,details) VALUES(?,?,?)',clock(),kind,JSON.stringify({ staffId:id, actor:actor?.username, ...details }))
  }
  const transact = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const value=fn();db.exec('COMMIT');return value }
    catch(error){db.exec('ROLLBACK');throw error}
  }
  transact(()=>{
    const columns=db.prepare('PRAGMA table_info(staff_users)').all()
    if(!columns.some(column=>column.name==='permission_override')) db.exec('ALTER TABLE staff_users ADD COLUMN permission_override TEXT')
    if(!columns.some(column=>column.name==='last_sign_in')) db.exec('ALTER TABLE staff_users ADD COLUMN last_sign_in INTEGER')
    if (one("SELECT id FROM staff_users WHERE role='owner'")) return
    const username=loginName(initialUser)
    if (username && validPassword(initialPassword) && (demo || initialPassword!=='liquidation-demo-staff')) {
      const key=salt()
      run("INSERT OR IGNORE INTO staff_users(username,name,role,salt,password) VALUES(?,?,'owner',?,?)",
        username,'Store owner',key,digest(initialPassword,key).toString('hex'))
    }
  })
  function clean({id,username,name,role,active,temporary,permission_override,last_sign_in}) {
    return {id,username,name,role,active:!!active,temporary:!!temporary,lastSignIn:last_sign_in,
      customPermissions:permission_override!==null,
      permissions:permission_override===null ? permissions[role] : JSON.parse(permission_override)}
  }
  function permissionOverride(value) {
    if(value===null || value===undefined) return null
    if(!Array.isArray(value) || value.length>assignable.length || value.some(permission=>!assignable.includes(permission)))
      fail(400,'Choose valid staff permissions. Manage staff is reserved for the owner.')
    return JSON.stringify(assignable.filter(permission=>value.includes(permission)))
  }
  function authenticate(raw,password) {
    const user=one('SELECT * FROM staff_users WHERE username=?',loginName(raw)??'')
    const valid=typeof password==='string' && password.length<=128
    const given=digest(valid?password:'',user?.salt??'00000000000000000000000000000000')
    if (!valid || !timingSafeEqual(given,Buffer.from(user?.password??'0'.repeat(128),'hex')) || !user?.active) fail(401,'Incorrect staff username or password.')
    const token=randomBytes(32).toString('hex')
    const at=clock()
    return transact(()=>{
      const current=one('SELECT * FROM staff_users WHERE id=?',user.id)
      if(!current.active || current.username!==user.username || current.password!==user.password)
        fail(401,'Incorrect staff username or password.')
      run('DELETE FROM staff_sessions WHERE expires<=?',at)
      run('UPDATE staff_users SET last_sign_in=? WHERE id=?',at,user.id)
      run('INSERT INTO staff_sessions VALUES(?,?,?)',hash(token),user.id,at+DAY/3)
      return {token,staff:clean({...current,last_sign_in:at})}
    })
  }
  function session(token) {
    if (!token) return null
    const user=one('SELECT u.* FROM staff_sessions s JOIN staff_users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1',
      hash(token),clock())
    return user ? clean(user) : null
  }
  function logout(token) { if(token) run('DELETE FROM staff_sessions WHERE token=?',hash(token)) }
  function setPassword(id,password,temporary) {
    const key=salt()
    run('UPDATE staff_users SET salt=?,password=?,temporary=? WHERE id=?',key,digest(password,key).toString('hex'),+temporary,id)
    run('DELETE FROM staff_sessions WHERE user_id=?',id)
  }
  function create(data,actor) {
    const username=loginName(data.username)
    const name=displayName(data.name)
    if (!username || !name ||
      !roles.includes(data.role) || !validPassword(data.password)) fail(400,'Enter a name, unique username, role, and temporary password of at least 14 characters.')
    const override=permissionOverride(data.permissions)
    return transact(()=>{
      if(one('SELECT id FROM staff_users WHERE username=?',username)) fail(409,'That username is already in use.')
      const key=salt()
      const id=Number(run('INSERT INTO staff_users(username,name,role,salt,password,temporary,permission_override) VALUES(?,?,?,?,?,1,?)',
        username,name,data.role,key,digest(data.password,key).toString('hex'),override).lastInsertRowid)
      audit('staff.created',id,actor,{username,role:data.role,permissions:override===null?null:JSON.parse(override)})
      return clean(one('SELECT * FROM staff_users WHERE id=?',id))
    })
  }
  function manage(id,data,actor) {
    return transact(()=>{
      const user=one('SELECT * FROM staff_users WHERE id=?',id)
      if (!user || user.role==='owner') fail(404,'Staff account not found.')
      const details={username:user.username}
      if (data.action==='reset') {
        if(!validPassword(data.password)) fail(400,'Use a temporary password of at least 14 characters.')
        setPassword(id,data.password,true)
      } else if (data.action==='role') {
        if(!roles.includes(data.role)) fail(400,'Choose a valid staff role.')
        const override=permissionOverride(data.permissions)
        run('UPDATE staff_users SET role=?,permission_override=? WHERE id=?',data.role,override,id)
        details.role=data.role
        details.permissions=override===null?null:JSON.parse(override)
        if(data.role!==user.role || override!==user.permission_override) run('DELETE FROM staff_sessions WHERE user_id=?',id)
      } else if (data.action==='profile') {
        const username=loginName(data.username), name=displayName(data.name)
        if(!username || !name) fail(400,'Enter a valid display name and username.')
        if(one('SELECT id FROM staff_users WHERE username=? AND id<>?',username,id)) fail(409,'That username is already in use.')
        run('UPDATE staff_users SET username=?,name=? WHERE id=?',username,name,id)
        if(username!==user.username) run('DELETE FROM staff_sessions WHERE user_id=?',id)
        details.username=username
        details.previousUsername=user.username
      } else if (data.action==='enable' || data.action==='disable') {
        run('UPDATE staff_users SET active=? WHERE id=?',+(data.action==='enable'),id)
        run('DELETE FROM staff_sessions WHERE user_id=?',id)
      } else if (data.action==='sessions') {
        run('DELETE FROM staff_sessions WHERE user_id=?',id)
      } else fail(400,'Unknown account action.')
      audit('staff.'+data.action,id,actor,details)
      return clean(one('SELECT * FROM staff_users WHERE id=?',id))
    })
  }
  function changePassword(actor,data) {
    if(!validPassword(data.password) || typeof data.current!=='string' || data.current.length>128 || data.current===data.password)
      fail(400,'Enter the current password and a different password of at least 14 characters.')
    transact(()=>{
      const user=one('SELECT * FROM staff_users WHERE id=?',actor.id)
      if(!user.active || !timingSafeEqual(digest(data.current,user.salt),Buffer.from(user.password,'hex'))) fail(401,'Incorrect current password.')
      setPassword(actor.id,data.password,false)
      audit('staff.password-changed',actor.id,actor,{username:user.username})
    })
  }
  return { authenticate,session,logout,create,manage,changePassword,
    list:()=>db.prepare('SELECT id,username,name,role,active,temporary,permission_override,last_sign_in FROM staff_users ORDER BY username').all().map(clean),
    activity:()=>db.prepare("SELECT at,kind,details FROM events WHERE kind GLOB 'staff.*' ORDER BY id DESC LIMIT 20").all(),
    roles, rolePermissions:permissions, can:(actor,permission)=>!!(actor && !actor.temporary && actor.permissions.includes(permission)) }
}

