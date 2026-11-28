# Pulse Attendance

Subject-based college attendance for **eSSL AiFace (Orcus)** biometric devices. Devices push their logs to this
app over the eSSL/ZKTeco **ADMS ("iclock") protocol on port 87**; the app turns those punches into per-subject
attendance using staff authorisation cards.

Plain Node.js, zero npm dependencies (uses the SQLite built into Node 22.13+).

![Dashboard](docs/dashboard.png)

## Run it

```bash
node --version        # 22.13 or newer
npm run demo          # optional: loads a demo college, staff, students and two devices
npm start             # web app on :8080, device push receiver on :87
```

Open `http://localhost:8080` and log in as `superadmin` / `admin@123` (set `SUPERADMIN_PASSWORD` before the
first start to choose another; change it under *My account*).

| Env var | Default | |
|---|---|---|
| `WEB_PORT` | `8080` | Web app. Browsers refuse to open port 87, so the UI cannot live there. |
| `PUSH_PORT` | `87` | Device push (ADMS) receiver. On Linux, ports below 1024 need root or `setcap`. |
| `DB_FILE` | `data/attendance.db` | SQLite database file. |

Allow TCP 87 in the Windows/Linux firewall of the PC running the app.

## Connect the devices

On each AiFace device: **Menu → COMM → Cloud Server Setting** (ADMS), set *Server Address* to this PC's LAN IP,
*Server Port* `87`, turn *Domain Name* off, and save. The device shows up under **Devices** on first contact
(auto-assigned when only one company exists, otherwise the super admin assigns it). Endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /iclock/cdata?SN=…` | handshake, returns push options |
| `POST /iclock/cdata?SN=…&table=ATTLOG` | attendance logs (`PIN⇥time⇥status⇥verify…`) |
| `GET /iclock/getrequest?SN=…` | device polls for commands (re-upload logs, pull a date range, reboot) |
| `POST /iclock/devicecmd?SN=…` | command results |

Test without hardware: `node scripts/simulate.js DEVA001 localhost:87 9001@09:00 1001@09:05 1002@09:12`
(PIN@HH:MM, today's date).

`npm run build:demo` writes `demo/pulse-attendance-demo.html`: one file that runs this same server code in the
browser (via sql.js) with sample data and a device simulator, for trying the app without installing anything.

## How attendance works

* **Company → subjects.** Each company (college) has many departments, set up here as **subjects**. Each subject
  has a **category** (Theory, Lab, Elective…) and reports are grouped by category.
* **Authorisation card.** Each subject has an *authorisation card ID*: the User ID enrolled on the device for the
  staff card of that subject. Nothing counts until it is punched.
* **20-minute window.** When the card is punched on *any* device of the company (Device A or Device B), every
  student punch on any of those devices from that moment until 20 minutes later is marked **Present** for that
  subject for the day. Punches before the card don't count. The window length is a setting.
* **Enrolment.** If a subject has enrolled students, only they count for it (so overlapping classes don't mix).
  A subject with nobody enrolled accepts any student.
* **Late or out-of-order data** is handled: when the card punch arrives after student punches, they are swept in.
  *Punch log → Reprocess* re-applies the rules after you add students or fix IDs.
* **Staff override.** Staff see their own classes with the number of students who attended, and can mark a
  student **absent even after they punched** (or present). Manual marks are never overwritten by device data
  and are recorded in the audit trail with the reason.
* **Students** log in and see their attendance per subject for the semester, with shortage warnings.

![Class roster](docs/roster.png)

## Roles

| Role | Can |
|---|---|
| **Super admin** (backend) | Create companies, admins and any user; change anyone's role/company, reset passwords, disable accounts, *log in as* any user; switch features and rules on/off globally or per company; assign devices. |
| **Admin** | Manage one company: subjects, categories, semesters, students (bulk import), staff, enrolment, devices, reports. |
| **Staff** | Their subjects' classes, attendance counts, manual absent/present, reports for their subjects. |
| **Student** | Their own attendance per subject. |

## Layout

```
src/server.js   two listeners: web (8080) + device push (87)
src/adms.js     ADMS / iclock receiver
src/engine.js   attendance rules (card → window → present)
src/api.js      JSON API and role checks
src/db.js       schema, settings / feature flags
public/         single-page UI (no framework)
test/           end-to-end tests: npm test
```
