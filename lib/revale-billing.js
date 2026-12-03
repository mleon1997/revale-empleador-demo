import { isAndreaDemo } from './revale-demo-presentation.js';

const clean = value => typeof value === 'string' ? value.trim() : '';
const fields = {
  fullName: {label:'nombres y apellidos', valid:s => s.length <= 180 && /\S\s+\S/u.test(s)},
  cedula: {label:'cédula de 10 dígitos', valid:s => /^\d{10}$/.test(s) && !/^(\d)\1{9}$/.test(s)},
  address: {label:'dirección', valid:s => s.length >= 3 && s.length <= 240},
  email: {label:'correo electrónico', valid:s => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)},
  phone: {label:'teléfono', valid:s => /^\+?[\d ().-]{7,32}$/.test(s) && /^\d{7,15}$/.test(s.replace(/\D/g,''))}
};

function validated(key, value) {
  const text = clean(value);
  return !/[\x00-\x1f\x7f]/.test(text) && fields[key].valid(text) ? text : null;
}

export function billingFromPerson(person = {}, input = person.billing_profile || {}) {
  const name = clean(person.first_name) && clean(person.last_name)
    ? validated('fullName', clean(person.first_name) + ' ' + clean(person.last_name)) : null;
  const id = validated('cedula', person.person_identification);
  const demo = isAndreaDemo({personId:person.id, email:person.email});
  // Andrea is a shared, publicly accessible demonstration account.
  const contact = demo ? {address:'Calle de Ejemplo 123, Quito (demo)', email:'andrea@example.com', phone:'0990000000'} : input;
  const recipient = {
    fullName:name || validated('fullName',input.fullName),
    cedula:id || validated('cedula',input.cedula),
    address:validated('address',contact.address),
    email:validated('email',contact.email ?? person.email),
    phone:validated('phone',contact.phone ?? person.mobile_phone)
  };
  return {recipient,complete:Object.values(recipient).every(Boolean),nameLocked:!!name,cedulaLocked:!!id,readOnly:demo,
    suggestedName:recipient.fullName || [clean(person.first_name),clean(person.last_name)].filter(Boolean).join(' ')};
}

const personSql = `SELECT id,first_name,last_name,person_identification,email,mobile_phone,billing_profile
  FROM revale.persons WHERE id=$1 AND active=true`;

async function loadPerson(sql, personId) {
  const [person] = await sql.query(personSql, [personId]);
  if (!person) throw Object.assign(new Error('Tu perfil de empleado no está disponible.'), {status:403});
  return person;
}

export async function getEmployeeBilling(sql, personId) {
  return billingFromPerson(await loadPerson(sql, personId));
}

export async function saveEmployeeBilling(sql, personId, input) {
  const person = await loadPerson(sql, personId);
  const profile = billingFromPerson(person, input || {});
  if (profile.readOnly) throw Object.assign(new Error('Esta cuenta de demostración usa datos de ejemplo.'), {status:403});
  const missing = Object.keys(fields).filter(k => !profile.recipient[k]);
  if (missing.length) throw Object.assign(new Error('Revisa estos datos para facturar a tu nombre: ' + missing.map(k => fields[k].label).join(', ') + '.'), {status:422});
  const saved = {...profile.recipient};
  if (profile.nameLocked) delete saved.fullName;
  if (profile.cedulaLocked) delete saved.cedula;
  if (saved.email === clean(person.email)) delete saved.email;
  if (saved.phone === clean(person.mobile_phone)) delete saved.phone;
  const [updated] = await sql.query(`UPDATE revale.persons SET billing_profile=$2::jsonb WHERE id=$1 AND active=true
    RETURNING id,first_name,last_name,person_identification,email,mobile_phone,billing_profile`, [personId,JSON.stringify(saved)]);
  if (!updated) throw Object.assign(new Error('Tu perfil de empleado no está disponible.'), {status:403});
  return billingFromPerson(updated);
}
