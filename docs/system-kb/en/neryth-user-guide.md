# Neryth CMMS User Guide

## I forgot my password. How do I reset it?
Also asked: forgot password, reset password, I cannot remember my password, password reset email not arriving, reset link expired, how to recover my account, lost password, new password rules
1. On the web login page click "Forgot Password?".
2. Enter your "Organization code" (your company's subdomain) and your email.
3. Click "Request Password Reset".
4. Open the email, check spam if it does not arrive, and follow the link.
5. Choose a new password: at least 8 characters with an uppercase letter, a lowercase letter and a digit.
The reset link can expire and works only once; if it fails, request a new one. In the mobile app, "Forgot password?" opens the same web reset page. An admin can also reset a user's password from Access Management.

## How do I sign in to the Neryth web app?
Also asked: how do I log in, login page, I cannot log in on the website, sign in with email, what do I enter on the login screen, username and password, where do I sign in on the web
1. Open the Neryth web app (app.neryth.com) in your browser.
2. Enter your "Email or Username" and your "Password".
3. Click "Sign In".
On app.neryth.com use your email address. If your email belongs to more than one company, a "Select a workspace" screen appears and you pick the company to enter. Neryth has no two-factor sign-in for company users, so there is no code to type. If you forgot your password use "Forgot Password?" on the same page. If you see "Too many attempts", wait a few minutes.

## How do I sign in to the Neryth mobile app (iOS or Android)?
Also asked: how do I log in on my phone, mobile app login, sign in on iPhone, sign in on Android, what is the workspace field, how to use the app on my phone, login to the mobile app
1. Open the Neryth app on your phone.
2. Enter "Workspace" (your company workspace, usually your company subdomain). The app remembers it next time.
3. Enter "Email or username" and "Password".
4. Tap "Sign in".
Any approved, active user can sign in to the mobile app with the same email and password as on the web. What you see follows your role. "Forgot password?" on the login screen opens the web reset page. If a blocking screen appears instead (verify your email, approval pending, trial ended, access suspended, user inactive), see the section about why you cannot sign in.

## What is a workspace and which workspace do I choose?
Also asked: select a workspace, what is the workspace field, what do I type in workspace, organization code, company subdomain, which company do I pick, I do not know my workspace
A workspace is your company's own Neryth space, identified by your company subdomain.
- Web: on app.neryth.com sign in with your email. If your email belongs to several companies, the "Select a workspace" screen lists them; choose the one you want. When resetting a password the same value is asked as "Organization code" (your company's subdomain).
- Mobile: type your company workspace in the "Workspace" field (for example your company subdomain). It is remembered for the next sign-in.
If you do not know your workspace or subdomain, ask your company administrator or the person who invited you.

## How do I change my password while signed in?
Also asked: change password, update my password, where is change password, new password, I want to change my password, password settings, my account password
On the web: open the profile menu in the header, choose "My Account", then use Change Password. The new password needs at least 8 characters with an uppercase letter, a lowercase letter and a digit. If you cannot sign in at all, use "Forgot Password?" on the login page instead.

## Why does it say "Too many attempts" when I sign in?
Also asked: too many attempts, too many login attempts, I am locked out, account locked after wrong password, cannot sign in too many tries, how long do I wait
"Too many attempts" means the sign-in was tried too many times in a short period, usually after wrong passwords. Wait a few minutes, then try again with the correct details. If you do not remember the password, use "Forgot Password?" on the web login page rather than guessing. The same message can appear on the mobile app.

## Why can't I sign in? What do the blocking screens mean?
Also asked: login not working, I invited someone but they cannot get in, why can't I sign in to the app, verify your email, approval pending, trial ended, access suspended, user inactive, why is my account blocked, cannot access the app, account not approved, why can I not log in
After a correct email and password you can still be stopped by one of these screens:
- "Verify your email": confirm the email (an admin can resend the confirmation from Access Management).
- "Approval is pending": an admin must approve your account first.
- "Trial access ended": the company's trial period is over; ask your company admin.
- "Account access suspended" or "User access inactive": an admin must restore or activate the account in Access Management.
Read-only accounts (Viewer) can sign in and look but cannot change work or submit requests. Wrong password: see the reset section. Too many attempts: wait a few minutes.

## Does Neryth have two-factor authentication (2FA)?
Also asked: can I enable 2fa for my account, 2FA, two factor, two-step verification, authenticator app, sms code, one time code, multi factor, MFA, security code at login
No. Neryth has no two-factor sign-in for company users, either on the web or in the mobile app. You sign in with email or username plus password. On the mobile app you can add an optional biometric unlock on top, which only unlocks the app on that device after it was in the background. Active sessions can be reviewed and ended under Sessions on the web.

## Why is the mobile app locked and how do I unlock it or use biometrics?
Also asked: what is the unlock screen for, Unlock Neryth, app asks to unlock, face id, fingerprint, biometric unlock, enable biometric unlock, app locks itself, unlock the app after background, touch id
After the app has been in the background it locks and shows "Unlock Neryth". Tap "Unlock" and confirm.
To turn on optional biometric unlock:
1. Go to Account, then "Security and devices".
2. In the "Biometric offline unlock" section tap "Enable biometric unlock".
This needs an internet connection and a recent password sign-in. If biometric unlock needs attention, the app asks you to sign in with your password again; your offline vault and pending work are not deleted.

## What are the user roles and what can each one do?
Also asked: can I approve things as a technician, what is the difference between manager and admin, roles, permissions, who can do what, what is a technician, what is a manager, what can a viewer do, what can a requester do, admin rights, user levels, access levels
Roles from highest to lowest: Super Admin, Admin, Manager, Technician, Viewer, Requester.
- Admin: everything in the company: settings, users, facilities, subscription, all facilities.
- Manager: can approve (with approval rights), generate reports, manage purchase orders; no company settings or billing.
- Technician: can raise and work on work orders and maintenance records (also needs the matching permission granted by an admin); cannot change maintenance plans or approve.
- Viewer: read-only.
- Requester: can only file requests (mobile app). No costs and no AI assistant.
Non-admin users only see the facilities assigned to them.

## What are ranks and why do I see "Insufficient permissions"?
Also asked: what is a rank, insufficient permissions, permission denied, I cannot create a work order, I do not have permission, rank permissions, why can't I approve, no access to this button, you do not have rights
Ranks add permissions on top of the role, for example create work orders, manage work orders, approve maintenance, manage documents, manage personnel. Admins create ranks in Settings, then Ranks, and give them to people in Personnel. Admins bypass rank checks.
A Technician or Manager without the needed rank permission sees "Insufficient permissions". Fix: ask an admin to give you a rank that includes that permission, or to change your account role in Access Management. A Viewer cannot change data at all.

## How do I switch the facility I am working in?
Also asked: change facility, select facility, switch vessel, switch plant, change site, I cannot see my facility, facility switcher, wrong facility, change vessel on mobile
- Web: use the facility switcher in the header ("Select Facility"). It lists only facilities you are assigned to. Most menu items need a facility selected.
- Mobile: Account, then the "Vessel / facility" item, and pick another one.
If a facility is missing from the list, you are not assigned to it: ask an admin to assign you in Personnel. Only admins see all facilities.

## How do I create a facility?
Also asked: add a facility, new facility, create a vessel, create a plant, add a site, facility wizard, new tenant site, how many facilities can I have
Only admins can create facilities.
1. Open Facilities in the sidebar and click the "New Facility" button (the word follows your sector terminology, for example "New Vessel"; the wizard is "Create New Facility").
2. Choose the Sector. It decides which features and terminology you get.
3. Fill in Details: name, identifier, flag or location.
4. Review and click "Create Facility".
The Free plan includes 1 facility; Team has 2 and Pro has 3 (see the subscription section). Assign people to the new facility in Personnel so they can see it.

## How do I add systems and parts (the asset structure)?
Also asked: how do I add a new machine to my plant, add a system, add a part, add equipment, add an asset, Systems page is read only, I cannot add a system, edit a part, delete a system, asset hierarchy, create machine
Assets are organized as facility, then system, then part. The "Systems" page is read-only; you add and edit things in the facility detail page.
1. Open Facilities and click the facility.
2. Click "Add System" to create a system, or use the icon button on a system row ("Add Part") to create a part under it. The system and part words follow your sector terminology (for example "Add Equipment" in Maritime).
3. Use edit or delete on an item when needed. Deleting a system also deletes everything under it.
Only admins can do this. Preventive maintenance intervals and running hours are also set when you edit a part.

## Why is the Systems menu called Vessel, Fleet or Plant in my account?
Also asked: sidebar names are different, menu says Vessel, why is it called Plant, Station instead of Systems, rename systems, terminology, change labels, my menu looks different from the guide
Sidebar labels follow your facility's sector terminology. The asset item is "Systems" by default and is renamed per sector, for example Vessel or Fleet for Maritime, Plant for Manufacturing, Station for Energy. Companies can also override terms. Admins can change them in Settings, then Terminology. The Dashboard is the Dashboard in every sector. Menu items also depend on your role, the sector and whether a facility is selected; Certificates, Surveys and Compliance only appear for certain sectors.

## How do I scan a QR code (web and mobile)?
Also asked: scan QR, scan asset, scan barcode, QR scanner not working, camera permission, scan with my phone, QR code rejected, scan on the website
- Web: click "QR / Barcode Scan" in the header (Chrome or Edge). The facility page opens with the scanned item highlighted.
- Mobile: open the Assets tab and tap "Scan asset QR". It needs an internet connection and camera permission.
On mobile only part (asset) labels work; facility and system labels are rejected, and the label must belong to your active facility. If scanning fails, check camera permission, connectivity and the active facility. You can also search the Assets tab by name or part number.

## How do I print QR labels for assets?
Also asked: QR code label, print labels, generate QR code, download QR as PNG, bulk labels, ZIP of QR codes, barcode label for part, label printing, QR sticker
- Single item: open the QR Code dialog on a facility or part. You can copy it, print it, or save it as PNG or SVG.
- Many items: open the facility detail page, click "Print Labels", choose the items, then print or "Download ZIP".
For scanning to work in the mobile app, use the part (asset) labels. Facility and system labels are rejected by the mobile scanner.

## How do I create a work order on the web?
Also asked: new work order, create a work order, add a job, how do I make a work order, open a ticket for a machine, create corrective work order, create planned work order, raise a work order
You need to be a Technician or above with the create permission.
1. Open Work Orders and click "New Work Order".
2. Fill in the required Title and Facility. Optional: type (Planned, Corrective, Emergency), priority (Low, Medium, High, Critical), system or part, description, dates, estimated hours, checklist steps and notes.
3. Click "Create" to open the work order right away, or "Save as draft" to keep it as a draft for now.
A "Repeat Issue Detected" warning appears when the same part had a similar problem within 90 days. A work order saved with "Create" starts as Open; only "Save as draft" makes it a Draft.

## What do the work order statuses mean (Draft, Open, In Progress, Completed, Cancelled)?
Also asked: work order status, what is draft, what does open mean, in progress, completed work order, cancelled, work order flow, why is my work order in draft, can I edit a completed work order
Flow: Draft (only if you chose "Save as draft"), then Open, then In Progress, then Completed. A work order created with "Create" starts as Open.
- Draft: created but not released. It is not shown in the mobile app.
- Open: released and ready to be worked.
- In Progress: someone has started the work.
- Completed: final; it cannot be reopened or deleted.
- Cancelled: stopped; a cancelled order can be reopened as a draft.
The list can be shown as List or Kanban with the "List view" and "Kanban view" buttons, with tiles for Overdue, Open, In Progress, Draft and Completed (30d).

## How do I start, continue and complete a work order on the web?
Also asked: start work order, begin a work order, continue work order, complete work order, close a work order, finish a job on the website, work order buttons, how to complete work order
On the work order detail page the main button depends on the status:
1. Draft: click "Release". It becomes Open.
2. Open: click "Start work". It becomes In Progress.
3. In Progress: click "Complete".
In the Complete dialog enter the work description, the actual duration (hours) and notes. All checklist steps must be ticked and all timers stopped first. The web "Complete" does not require evidence files. If the order is linked to a part, completing also adds an entry to the Maintenance page for a manager to review. If someone else changed the order meanwhile, the page refreshes and says it was modified by another user.

## How do I assign a work order to a person?
Also asked: assign work order, give a job to a technician, who is assigned, change assignee, assigned person, reassign work order, make work order visible to technician
Admins pick the "Assigned Person" in the create dialog. Assigning someone to a Draft work order makes it Open, which also releases it so that person sees it on mobile under Assigned. Technicians see the work assigned to them in My Work. If the person cannot see it, check that the order is not still Draft and that they are assigned to the facility.

## How do I cancel a work order or reopen a cancelled one?
Also asked: cancel work order, delete work order, remove a work order, undo cancel, reopen cancelled order, I created a work order by mistake, can I delete a completed work order
Managers and admins can use "Cancel" on the work order detail page. A cancelled order can be reopened as a draft. Completed work orders are final and cannot be deleted.

## How do I add checklist steps to a work order? Are checklist templates applied automatically?
Also asked: checklist on work order, add checklist steps, work order checklist, are templates used automatically, checklist not appearing on the work order, tick checklist items
Checklist templates from the Checklists page are not applied to work orders automatically. Checklist steps are typed per work order, in the "Checklist" section ("Add new step...") when you create it. On the web all steps must be ticked before "Complete". On mobile each step is answered "Yes" or "No" during the work. Use the Checklists page (admins and managers) only to build and keep reusable templates for reference.

## Why can't I see my work order on the mobile app?
Also asked: my technician cannot see the job I gave him, why is the work order I created not showing in the app on my phone, work order not showing on phone, missing work order mobile, why is the job not on the app, my assigned work order does not appear, work order not visible on mobile, where is my work order
Most often the work order is still in Draft. Drafts are not shown in the mobile app. It becomes visible when it is released: click "Release" on the web (it becomes Open) or assign a person to it.
Also check:
- The mobile My Work list shows Open, In Progress and On hold orders only.
- Technicians see orders assigned to them under "Assigned"; Managers and above also have "Facility".
- You are in the right facility (Account, then facility switch) and are assigned to it.
- Pull down to refresh and check you are online or the cache is still valid.

## How do I complete a work order on the mobile app, step by step?
Also asked: complete work order on phone, finish a job on mobile, how do I complete a job on the app, mobile work order steps, start work on mobile, submit work, how do I close work order on mobile
1. Open the Work tab ("My Work") and tap the work card, then "Start work".
2. Checks: answer each checklist item "Yes" or "No".
3. Work details: meter reading, "Add my working time to this job", an optional comment, and parts used from facility inventory.
4. Evidence: "Add photo evidence", "Add PDF document" or "Add signature".
5. Tap "Review completion", then "Review and submit", then "Save on this device".
The app sends it when online; the order becomes Completed and, if linked to a part, an entry is added to Maintenance for review. You can "Pause" and "Resume"; closing keeps the draft on the device.

## What evidence do I need to complete a work order on mobile?
Also asked: how do I take a photo as evidence for my job, evidence required, add photo evidence, signature, PDF document, cannot submit without evidence, how many photos, evidence size limit, why can't I finish the job
Completing a work order on mobile needs at least one evidence item: a photo, a PDF or a signature. The limit is 10 items and 10 MB per item. Use "Add photo evidence", "Add PDF document" or "Add signature". Without evidence the review step will not let you submit. The web "Complete" button does not require evidence. Maintenance records on the web take up to 5 photos (JPEG, PNG or WebP, 10 MB each).

## Can I use the mobile app offline?
Also asked: what do I do when the app says offline, how do I finish a job when I have no signal, I have no internet, offline mode, no internet, work without connection, works without signal, what works offline, what needs internet, offline access days, can I finish a job offline
Yes, partly. Works offline: your cached My Work list and local drafts, while offline access is valid (default 7 days; the company sets 1 to 30 days). Finished work is saved on the device and sent when you are online again.
Needs a connection: new requests, QR scanning, approvals, the assistant, notification setup, biometric setup, device revocation and closing the account. After the offline access period ends you need to be online again.

## What do the sync states and the Sync Center mean?
Also asked: sync pill, Sync Center, Sync now, sync failed, retry sync, conflict, rejected, needs attention, waiting to send, saved on this device, why is my work not syncing
The pill at the top shows: Synced (time), Syncing, Offline, "Offline · waiting to send", or "Needs action". Tap it to open the Sync Center. "Sync now" is also in Account.
A saved job moves through: Saved on this device, Uploading evidence, Waiting to send, Sending, Saved to server. Problem states are Retry scheduled, Conflict, Rejected and Needs attention. The Sync Center can filter records by "Retry", "Conflict", "Rejected" and "Needs attention", and you can choose "Retry sync", "Review later", "Correct local change" or "Omit local change". Unsynced work exists only on that device.

## What happens if I lose my phone or it breaks with unsynced work?
Also asked: I dropped my phone in the sea and had unsent work, lost device, lost phone, stolen phone, phone broke before sync, can I recover offline work, unsynced work lost, revoke a lost device, someone has my phone
Work that was saved on the device but never sent exists only on that phone. If the device is lost while offline, that unsynced work cannot be recovered. Everything already synced is on the server.
For a lost phone go to Account, "Security and devices" on a working device, or Sessions on the web, and revoke the lost device so it can no longer access your account.

## How do I approve completed work on the mobile app?
Also asked: mobile approvals, Approvals tab, approve field completion, request correction, awaiting review, why do I not see Approvals, approve on phone, send back for correction
The Approvals tab is shown to Managers and Admins.
1. Open Approvals and tap a completed job that is "Awaiting review".
2. Choose "Approve field completion" or "Request correction".
3. A comment is required when you request a correction.
You need an internet connection and approval rights (admin or a rank that can approve). Without approval rights you cannot approve even if the tab is visible.

## How does preventive maintenance (PM) scheduling work?
Also asked: preventive maintenance, scheduled maintenance, maintenance interval, warning days, automatic work orders, recurring maintenance, PM schedule, why was a work order created automatically, planned maintenance
Preventive maintenance is set on each part: open Facilities, the facility, then edit the part. Set the maintenance interval (days) and warning days, and optionally running-hours tracking.
A daily job creates a Planned work order when a part enters its warning window. It is Open if the part has an assigned person, otherwise Draft. No duplicate is created while one is still open. Approving the resulting maintenance record moves the next maintenance date. Admins edit these settings; Technicians cannot change PM schedules.

## How do I update running hours or the counter of a part?
Also asked: how do I put my engine hours in, running hours, hour meter, update counter, add measurement, engine hours, meter reading, counter cannot go down, hours based maintenance
Running-hours tracking is switched on per part (edit the part: current counter, interval in hours, warning threshold). On a tracked part use "Update Counter" to enter the new reading. The value cannot go below the current counter. "Add Measurement" is a separate action for other readings. When the interval in hours is nearly reached, a Planned work order is created like in time-based maintenance.

## How do I approve or reject a maintenance record on the web?
Also asked: how do I approve a maintenance record on the web, approve maintenance record, reject maintenance record, pending approval, approval on web, who can approve, rejection note, approve completed work, maintenance approval
Open Maintenance (the page is "Maintenance Records"). Pending records can be approved or rejected by admins or by users whose rank can approve; a rejection needs a note. Approving deducts the BOM parts from stock and moves the part's next maintenance date. A technician can edit their own pending record within 24 hours. Entries arrive as "Pending Approval" when a job linked to a part is completed. Technicians cannot approve.

## How do I create a maintenance record?
Also asked: new maintenance record, log maintenance, add maintenance entry, maintenance history, edit maintenance record, upload maintenance photos, record work done
Open Maintenance ("Maintenance Records") and click "New Record". Technicians with the right permission can create them. Add up to 5 photos (JPEG, PNG or WebP, 10 MB each). The record then waits for a reviewer's decision. You can edit your own pending record within 24 hours. Records are also created automatically when a work order linked to a part is completed.

## How do I submit a request (report a problem)?
Also asked: can a viewer create a request, create a request, report a fault, raise a request, request form on web, how does a requester work, where is the request button, report an issue, new request on phone
Requests can only be filed from the mobile app; there is no request form on the web.
1. Tap the "+" button ("New request"). It is not available to Viewers.
2. Enter the issue title, a description and a priority (Low, Medium, High, Critical).
3. Tap "Create request".
You need a connection. The request becomes a draft Corrective work order that managers review on the web. Track it under "My requests" in the Work tab.

## How do I manage inventory and adjust stock?
Also asked: inventory, add an inventory item, restock, remove stock, stock count, stock movements, spare parts, opening stock, new item quantity is zero
Everyone can view Inventory. Admins add items, adjust stock and see movements. New items start at zero quantity, so use "Restock" to enter opening stock. Adjustments are Restock, Remove or Count correction. Approving a maintenance record deducts its BOM parts from stock.

## How do I add or edit suppliers?
Also asked: suppliers, add a supplier, vendor list, edit supplier, delete supplier, supplier contact, who can add suppliers
Open Suppliers (under Assets). Admins can add, edit and delete suppliers.

## How do purchase orders work?
Also asked: how do I approve a purchase order, purchase order, create PO, approve purchase order, receive goods, place order, download PDF, PO statuses, who can approve purchase orders, partially received
Technician and above can create, edit and submit purchase orders. Manager and above can approve, reject, place the order, receive and cancel. Statuses: Draft, Pending Approval, Rejected, Approved, Sent, Partially Received, Received, Cancelled. Use "Download PDF" to get a copy. Purchase orders are found under Purchase Orders in the Assets group, and can be created from an approved material request.

## How do I request materials (material requests)?
Also asked: how do I make a material request, material request, request spare parts, submit for approval, pending approvals, reject material request, create purchase order from request, my requests tab
Open Material Requests. There are two tabs: "My requests" and "Pending approvals".
1. Click "New material request" (Technician or above).
2. Choose the facility, give a reason, and add items with quantities. It is saved as Draft.
3. Click "Submit for approval".
4. An approver uses "Approve request" or "Reject request" (a reason is required for rejection).
5. After approval, click "Create purchase order".

## How do I track certificates, surveys and compliance?
Also asked: I want to see which certificates are about to expire, certificates, certificate expiry, expiring certificate alert, surveys, compliance, why do I not see Certificates, maritime certificates, where are surveys
These are sector modules: Certificates appear for Maritime, Aviation, Energy and Water and Wastewater; Surveys for Maritime; Compliance for Maritime, Aviation, Energy and Water and Wastewater. They sit under Reference in the sidebar. Certificates track expiry and alert 30 days before expiry. Editing Surveys and Compliance needs Manager or above. If you do not see them, your facility's sector does not include them or no facility is selected.

## What are SLA Configurations and why can't I see them?
Also asked: SLA, service level agreement, response time, resolution time, escalation, SLA menu missing, enable SLA module
SLA Configurations appear only when the SLA module is on for the facility. An admin turns it on in the facility detail page under Advanced modules. There you set response and resolution times in minutes and escalation thresholds. Select the facility first, because most menu items need one.

## How do I create checklist templates?
Also asked: checklist template, build a checklist, clone checklist, required field, checklist builder, Checklists page, inspection form
Open Checklists in the sidebar (admins and managers). The builder lets you set a name and description, add fields, mark fields as required, set options, and clone an existing template. Note: templates are not applied to work orders automatically. Work order checklist steps are typed on each work order.

## How do I generate reports and export them?
Also asked: reports, work order summary, maintenance cost report, inventory status, SLA performance, equipment health, export to excel, export PDF, schedule a report, scheduled reports
Viewer and above can see saved reports; Manager and above can generate them. Open Reports and choose: Work Order Summary, Maintenance Cost, Inventory Status, SLA Performance or Equipment Health. Pick a range: Last 30 Days, Last 90 Days, Year to Date or Last Year. Export as Excel, CSV, PDF or JSON. Scheduled (automatic) reports are not available yet.

## How do I add a user or invite someone (Access Management)?
Also asked: create user, invite user, add a new employee, Access Management, user invitation email, account permission, resend confirmation, deactivate user, approve user, user limit reached, remove user
Admins only. Access Management decides who can sign in.
1. Open Access Management and click "Create user".
2. Enter name, email and "Account permission" (Admin, Manager, Technician, Viewer or Requester).
3. An invitation email is sent.
Row actions: approve, restore, reset password, resend confirmation, activate or deactivate. The last active admin cannot be removed. If you hit the plan user limit, deactivate an unused account or upgrade; only active accounts use a plan seat.

## How do I manage personnel, ranks and facility assignments?
Also asked: personnel, assign person to facility, give rank, component responsibilities, create rank, user cannot see facility, who is assigned, rank permissions
Open Personnel. Set each person's rank, facility assignments and component responsibilities. Create the ranks first in Settings, then Ranks, and tick the permissions they carry. Non-admins only see facilities they are assigned to, so a missing facility usually means a missing assignment. Personnel is separate from Access Management: Personnel sets what someone can do, Access Management decides whether they can sign in.

## Can my staff use the mobile app? How do I give them access?
Also asked: give mobile access, staff mobile app, technician phone access, invite technicians to the app, same password as web, who can use the mobile app, mobile login for workers
Any approved, active user can sign in to the mobile app with the same email and password as on the web, and the same workspace. There is no separate mobile account. What they see follows their role: Technicians get My Work, Managers and Admins also get Approvals and the Facility segment, Requesters only create requests. Create the person in Access Management, approve them, and assign them to a facility in Personnel.

## How do I upload manuals and documents?
Also asked: what is the maximum file size for a manual, upload manual, add a manual, upload pdf, upload documentation, file size limit, allowed file types, upload failed, manuals page, how big can a manual be
1. Open Manuals and click "Upload".
2. Enter title, description and category.
3. Choose the facility, or leave it not tied to a facility.
4. Pick the file and upload.
The server accepts files up to 10 MB each (the form may say 50MB, but 10 MB is the real limit). Types: pdf, doc, docx, xls, xlsx, ppt, pptx, txt, md, jpg, jpeg, png. You need the document-management permission (admins always have it). Limit: 10 uploads per 15 minutes.

## Why can't the assistant find my manual? What do the indexing statuses mean?
Also asked: manual not searchable, indexing failed, retry indexing, Not indexed, Queued, Indexing, Ready, assistant does not know my manual, scanned pdf not searchable
After upload a manual is indexed for the AI assistant. Statuses: Not indexed, Queued, Indexing, Ready, Indexing failed. If it failed, use "Retry indexing". Only "Ready" manuals can be searched. A manual must be assigned to a facility to be searchable, and scanned images without text cannot be searched. Select the right facility when asking questions.

## How do I use the AI assistant on the web?
Also asked: assistant, AI help, ask a question about a manual, Work Order Copilot, Help tab, Manual tab, Maintenance tab, why is the assistant missing, chat with manuals
Click the assistant button. It has three tabs: "Help" (how to use Neryth), "Manual" (answers from your facility's uploaded manuals) and "Maintenance". Manual and Maintenance need a facility selected. A Work Order Copilot is on the work order page. The assistant is not available to Requesters. Per user limits: 5 questions per minute and 100 per day.

## What is the monthly AI quota and why am I out of AI assists?
Also asked: AI limit, AI assists, AI quota, out of questions, assistant limit reached, how many AI questions, rate limit, daily limit, AI usage this month
Every user can ask at most 5 questions per minute and 100 per day. On top of that the company shares a monthly pool: AI assists per active user times the number of active users, over a rolling 30 days. See the Subscription page, which shows it as "N per user × N users = N this month". Per user per month: Free 10, Starter 50, Team 80, Pro 130, Enterprise 200. When the pool is empty, wait for it to refill or ask your admin about the plan.

## How do I use the assistant in the mobile app?
Also asked: mobile assistant, app help, ask the AI on my phone, manuals assistant on mobile, assistant sources, character limit, assistant not working offline
Open Account, then "Assistant". Choose "Manuals" (answers from your facility's uploaded manuals) or "App help" (answers from this guide). It works online only, the question can be up to 4000 characters, and answers show their sources. The same AI limits as on the web apply. It is not available to Requesters.

## What can I change in Settings?
Also asked: settings, company settings, facility types, maintenance types, terminology, API and integrations, demo data, clear all data, who can open settings
Settings are for admins: Facility Types, Ranks, Maintenance Types, Terminology, Language, API & Integrations and Demo Data. Careful: "Clear All Data" under Demo Data deletes all company data permanently. Create ranks here before assigning them in Personnel.

## How do I change the language of the app?
Also asked: change language, switch to Turkish, switch to English, language setting, app language on phone, 11 languages, interface language, which languages
Neryth supports 11 languages.
- Web: use the language picker on the sign-in pages, or an admin can use Settings, then Language.
- Mobile: Account, then Interface settings, then Language.

## How do I change the theme, dark mode or color?
Also asked: dark mode, light mode, color theme, appearance, night mode, motion setting, change theme on phone
In the mobile app go to Account, Interface settings. "Color theme" can follow the device or be set to light or dark, and there is a "Motion" setting. This guide does not describe a theme setting for the web app.

## What are Sessions and why do I see "Active device limit reached"?
Also asked: active sessions, device limit, too many devices, revoke session, log out other devices, signed in on another device, 3 devices, remove device
Each user can have 3 active devices (5 for admins). If you see "Active device limit reached", remove a device first. On the web open the profile menu, then Sessions ("Active Sessions"), click the "Remove device" (trash) button on a device you no longer use and confirm in the "Revoke Session" dialog. This ends that session.

## How do I manage or revoke devices in the mobile app?
Also asked: how do I revoke a device on my phone, mobile devices, revoke device, security and devices, remove my old phone, sign out a device, lost phone, see my devices
Open Account, then "Security and devices". The devices list lets you use "Revoke device". "Revoke this device" signs you out. Revoking needs an internet connection.

## How do notifications and push notifications work?
Also asked: where can I see my notifications, notifications, push notifications, enable notifications, I do not get alerts, Action needed, Recently updated, operational notifications, notification bell
- Web: the notifications icon is in the header.
- Mobile: the Notifications tab lists updates such as "Action needed", "Recently updated" and "Sync needs attention".
To turn on push on your phone, go to Account, then "Security and devices", and choose "Enable operational notifications". It needs an internet connection.

## How do I see my subscription and what do the plans include?
Also asked: what plans are available, what do they cost, how much does it cost, subscription, plan, pricing, upgrade plan, free plan limits, how many users, storage limit, change plan, pay, billing, Starter Team Pro Enterprise
Admins open Subscription to see plan, status, "Active users", "Facilities", "Protected storage" and "AI assists this month".
- Free: 3 users per facility, 1 facility, 250 MiB storage, 10 AI assists per user.
- Starter: 50 AI assists per user.
- Team: 2 facilities, 80 AI assists per user.
- Pro: 3 facilities, 130 AI assists per user.
- Enterprise: by contract, 200 AI assists per user.
Paid checkout is not available in the app; plan changes go through support.

## How do I register a new company?
Also asked: how do I register my company, sign up, create an account, register company, start free trial, new company, subdomain, how to get started, create workspace
On the registration page fill in Company Name, Subdomain, Full Name, Email, Password and accept the consent. You start on the Free plan, then verify your email. The subdomain becomes your workspace and organization code. After signing in, create your first facility and invite your team in Access Management.

## How do I delete my account?
Also asked: can I delete my account on the website, delete account, remove my account, close my account, delete my data, GDPR deletion, account deletion on web, I want to leave, erase my profile
Account deletion is only available in the mobile app. There is no self-service deletion on the web.
1. In the mobile app open Account, then "Privacy and account deletion".
2. Tap "Request account deletion".
3. Enter your current password and an optional reason, then "Confirm deletion request".
You need an internet connection. Access and devices are revoked; maintenance audit records may be kept in pseudonymized form. The status is shown after you submit.

## How do I sign out?
Also asked: log out, logout, sign off, exit the app, how to log out on web, how to log out on phone
- Web: open the profile menu in the header and choose "Log Out".
- Mobile: Account, then "Sign out".
On mobile, unsynced work stays on the device until it is sent; "Sync now" in Account sends it. To end a session on another device use Sessions on the web or "Security and devices" on mobile.

## Where do I find things in the web app (menu, search, shortcuts)?
Also asked: sidebar, navigation, where is the menu, command palette, search shortcut, Ctrl+K, dashboard, where is X in the app, menu groups
Sidebar groups: Main Menu (Dashboard, Work Orders, Maintenance, SLA Configurations, Checklists), Assets (Systems, Inventory, Suppliers, Purchase Orders, Material Requests), Reference (Manuals, Certificates, Surveys, Compliance), Insights (Reports) and Management (Facilities, Personnel, Access Management, Settings, Subscription). The header has the facility switcher, the command palette (Ctrl+K), QR scan, notifications and the profile menu. Items depend on your role, sector and selected facility.

## What do the mobile app tabs do?
Also asked: where do I find my assigned jobs on the phone, mobile tabs, My Work, Work tab, Assets tab, Account tab, Today and Overdue, Assigned, Facility, My requests, bottom navigation
The mobile app has five tabs: "Work" ("My Work"), "Approvals" (Manager and Admin), "Assets" (not Requester), "Notifications" and "Account". In My Work the segments are "Assigned" (not Requester), "Facility" (Manager and above) and "My requests". The tiles "Today" and "Overdue" filter the list, and pulling down refreshes it.
