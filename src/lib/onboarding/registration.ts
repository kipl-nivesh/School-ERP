export const SCHOOL_PASSWORD = { min: 12, max: 1024 } as const;

export const schoolFields = [
  { name: 'name', label: 'School name', min: 3, max: 160, type: 'text' },
  { name: 'contactEmail', label: 'School contact email', min: 3, max: 254, type: 'email' },
  { name: 'phone', label: 'Contact number', min: 7, max: 20, type: 'tel' },
  { name: 'address', label: 'Street address', min: 3, max: 255, type: 'text' },
  { name: 'city', label: 'City', min: 2, max: 100, type: 'text' },
  { name: 'region', label: 'State or region', min: 2, max: 100, type: 'text' },
  { name: 'postalCode', label: 'Postal code', min: 3, max: 20, type: 'text' },
  { name: 'board', label: 'Education board', min: 2, max: 80, type: 'text' },
  { name: 'timezone', label: 'School timezone', min: 1, max: 80, type: 'text' },
  { name: 'adminName', label: 'Primary Admin full name', min: 2, max: 160, type: 'text' },
  { name: 'adminEmail', label: 'Primary Admin email', min: 3, max: 254, type: 'email' },
] as const;

export function field(form: FormData, name: string) {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === 'string' ? values[0] : '';
}

export function isRegistrationEmail(value: string) {
  return value.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

export function readSchoolDetails(form: FormData) {
  const errors: Record<string, string> = {};
  const values = Object.fromEntries(schoolFields.map(item => {
    const value = field(form, item.name).trim();
    if (value.length < item.min || value.length > item.max || /[\x00-\x1f\x7f]/.test(value)) {
      errors[item.name] = `Enter ${item.min} to ${item.max} characters.`;
    } else if (item.type === 'email' && !isRegistrationEmail(value)) {
      errors[item.name] = 'Enter a valid email address.';
    } else if (item.type === 'tel' && !/^\+?[0-9 -]{7,20}$/.test(value)) {
      errors[item.name] = 'Use digits, spaces, or hyphens, with an optional leading +.';
    } else if (item.name === 'timezone') {
      try { new Intl.DateTimeFormat('en-IN', { timeZone: value }); }
      catch { errors[item.name] = 'Enter an IANA timezone such as Asia/Kolkata.'; }
    }
    return [item.name, item.type === 'email' ? value.toLowerCase() : value];
  }));
  const { adminEmail, ...details } = values;
  return { adminEmail, details, errors };
}
