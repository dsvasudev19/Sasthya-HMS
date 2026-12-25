/**
 * Every word the patient sees: English and Hindi side by side in this one table, Telugu under the same keys in strings.te.ts. {name} marks a place that is filled in.
 *
 * HINDI AND TELUGU NEED A NATIVE CHECK. Both were written with the app and have not been read by a member of a hospital's staff who speaks them. Medical
 * and money words especially must be checked before patients see them. Names of people, hospitals, medicines and tests are shown as the hospital wrote them.
 */
import { TELUGU } from './strings.te'

export const STRINGS = {
  // ── getting in ──
  signInTitle: ['Sign in with your mobile number', 'अपने मोबाइल नंबर से साइन इन करें'],
  signInSub: ['Use the number your hospital has for you. We send a code to it.', 'वही नंबर दें जो आपके अस्पताल के पास है। हम उस पर एक कोड भेजेंगे।'],
  mobile: ['Mobile number', 'मोबाइल नंबर'],
  mobileBad: ['Enter a 10-digit Indian mobile number', '10 अंकों का भारतीय मोबाइल नंबर लिखें'],
  sendCode: ['Send me a code', 'कोड भेजें'],
  codeTitle: ['Type the code', 'कोड लिखें'],
  codeSent: ['Sent by SMS to {phone}. It works for 5 minutes.', '{phone} पर एसएमएस भेजा गया है। यह 5 मिनट तक चलेगा।'],
  code: ['6-digit code', '6 अंकों का कोड'],
  signIn: ['Sign in', 'साइन इन करें'],
  codeAgain: ['Send the code again', 'कोड दोबारा भेजें'],
  codeAgainIn: ['Send again in {s} seconds', '{s} सेकंड बाद दोबारा भेज सकते हैं'],
  codeWrong: ['That code is wrong or too old. Check it, or ask for a new one.', 'यह कोड गलत है या पुराना हो गया है। फिर से देखें या नया कोड मँगाएँ।'],
  otherNumber: ['Use another number', 'दूसरा नंबर इस्तेमाल करें'],
  neverAsk: ['Nobody from the hospital will ever ask you for this code.', 'अस्पताल का कोई भी व्यक्ति आपसे यह कोड कभी नहीं माँगेगा।'],
  lostSession: ['Please sign in again.', 'कृपया दोबारा साइन इन करें।'],
  signOutNotTold: ['You are signed out on this phone. The server could not be told because there was no connection.', 'आप इस फ़ोन पर साइन आउट हो गए हैं। कनेक्शन न होने से सर्वर को सूचना नहीं दी जा सकी।'],
  stuck: ['Cannot reach the hospital', 'अस्पताल से संपर्क नहीं हो पा रहा'],
  stuckSub: ['You are still signed in. Nothing is saved on this phone yet, so it needs a connection to begin.', 'आप अब भी साइन इन हैं। इस फ़ोन पर अभी कुछ सहेजा नहीं गया है, इसलिए शुरू करने के लिए कनेक्शन चाहिए।'],
  opening: ['Opening', 'खुल रहा है'],
  locked: ['Locked', 'लॉक है'],
  lockedSub: ['Use your fingerprint, face or phone PIN.', 'अपना फ़िंगरप्रिंट, चेहरा या फ़ोन पिन इस्तेमाल करें।'],
  unlock: ['Unlock', 'खोलें'],
  lockPrompt: ['Open your health records', 'अपना स्वास्थ्य रिकॉर्ड खोलें'],
  // ── stays, medicine orders, Google ──
  stays: ['Hospital stays', 'अस्पताल में भर्ती'], stayDetail: ['Your stay', 'आपकी भर्ती'], noStays: ['No hospital stays', 'कोई भर्ती नहीं'],
  inHospital: ['In hospital', 'अस्पताल में'], discharged: ['Discharged', 'छुट्टी हो गई'], leftOn: ['Went home on {date}', '{date} को घर गए'],
  admittedFor: ['Admitted for', 'भर्ती का कारण'], dischargedOn: ['Went home on', 'घर जाने की तारीख'], expectedHome: ['Expected to go home', 'घर जाने की संभावित तारीख'],
  diagnosis: ['Diagnosis', 'निदान'], whatHappened: ['What happened', 'अस्पताल में क्या हुआ'], treatmentGiven: ['Treatment given', 'दिया गया इलाज'], conditionLeaving: ['Condition when leaving', 'जाते समय हालत'],
  takeHome: ['Medicines to take at home', 'घर पर लेने की दवाएँ'], warningSigns: ['Come back at once if', 'ऐसा हो तो तुरंत आएँ'],
  summaryLater: ['The summary appears here when you are discharged.', 'छुट्टी होने पर सारांश यहाँ दिखेगा।'],
  summaryPdf: ['Open discharge summary', 'छुट्टी का सारांश खोलें'], finalBill: ['See the final bill', 'अंतिम बिल देखें'], billSoFar: ['Open the bill so far', 'अब तक का बिल खोलें'],
  orders: ['Medicine orders', 'दवा के ऑर्डर'], order: ['Order medicines', 'दवा मँगाएँ'], noOrders: ['No medicine orders', 'दवा का कोई ऑर्डर नहीं'],
  ordersSub: ['Ask the hospital pharmacy to keep your medicines ready. You collect and pay at the counter.', 'अस्पताल की दवा दुकान से दवाएँ तैयार रखने को कहें। काउंटर पर लें और वहीं भुगतान करें।'],
  orderFromRx: ['Order from a prescription', 'पर्चे से दवा मँगाएँ'], orderMedicines: ['Order these medicines', 'ये दवाएँ मँगाएँ'],
  noteToPharmacy: ['Note to the pharmacy (optional)', 'दवा दुकान के लिए संदेश (ज़रूरी नहीं)'], payAtCounter: ['You pay at the counter. The pharmacist may ask to see the prescription.', 'भुगतान काउंटर पर होगा। दवा देने वाले पर्चा माँग सकते हैं।'],
  askPharmacy: ['Ask the pharmacy to keep them ready', 'दवाएँ तैयार रखने को कहें'], orderSent: ['Order sent', 'ऑर्डर भेज दिया'], orderSentSub: ['Wait until it says ready before you come.', 'आने से पहले तैयार होने की सूचना का इंतज़ार करें।'],
  alreadyOrdered: ['There is already an order for this prescription.', 'इस पर्चे का ऑर्डर पहले से है।'], cancelOrder: ['Cancel order', 'ऑर्डर रद्द करें'], cancelOrderAsk: ['Cancel this order?', 'यह ऑर्डर रद्द करें?'],
  mREQUESTED: ['Sent to pharmacy', 'दवा दुकान को भेजा'], mREADY: ['Ready to collect', 'लेने के लिए तैयार'], mDECLINED: ['Not accepted', 'स्वीकार नहीं हुआ'], mCOLLECTED: ['Collected', 'ले लिया'], mCANCELLED: ['Cancelled', 'रद्द'],
  googleSignIn: ['Continue with Google', 'गूगल से आगे बढ़ें'], googleNotLinked: ['Sign in with your mobile number once, then connect Google under your profile.', 'एक बार मोबाइल नंबर से साइन इन करें, फिर अपनी प्रोफ़ाइल में गूगल जोड़ें।'],
  googleTitle: ['Google sign-in', 'गूगल साइन इन'], googleOnSub: ['Connected. You can sign in without a code.', 'जुड़ा हुआ है। आप बिना कोड के साइन इन कर सकते हैं।'], googleOffSub: ['Connect your Google account to sign in without a code next time.', 'अगली बार बिना कोड के साइन इन करने के लिए अपना गूगल खाता जोड़ें।'],
  googleConnect: ['Connect Google', 'गूगल जोड़ें'], googleRemove: ['Disconnect Google', 'गूगल हटाएँ'],
  // ── everywhere ──
  back: ['Back', 'वापस'], close: ['Close', 'बंद करें'], cancel: ['Cancel', 'रद्द करें'], tryAgain: ['Try again', 'फिर कोशिश करें'], next: ['Continue', 'आगे बढ़ें'], done: ['Done', 'हो गया'],
  loading: ['Loading', 'लोड हो रहा है'], more: ['Show more', 'और दिखाएँ'], open: ['Open', 'खोलें'], call: ['Call {phone}', '{phone} पर फ़ोन करें'],
  offline: ['No connection. You see what was saved on this phone.', 'कनेक्शन नहीं है। आप इस फ़ोन पर सहेजी गई जानकारी देख रहे हैं।'],
  savedAt: ['Saved copy from {when}. It may have changed since.', '{when} की सहेजी गई प्रति। तब से इसमें बदलाव हो सकता है।'],
  noData: ['No connection, and nothing saved on this phone', 'कनेक्शन नहीं है और इस फ़ोन पर कुछ सहेजा नहीं है'],
  cannotShow: ['This cannot be shown', 'यह नहीं दिखाया जा सकता'],
  noAnswer: ['Cannot reach the server. Check your internet connection and try again.', 'सर्वर से संपर्क नहीं हो पा रहा। अपना इंटरनेट देखें और फिर कोशिश करें।'],
  failed: ['This did not work.', 'यह नहीं हो पाया।'],
  maintenance: ['The service is being repaired. Please try again in a little while.', 'सेवा में मरम्मत का काम चल रहा है। थोड़ी देर बाद फिर कोशिश करें।'],
  waitMinutes: ['Too many tries. Wait {n} minutes and try again.', 'बहुत बार कोशिश हो चुकी है। {n} मिनट रुककर फिर कोशिश करें।'],
  builtWrong: ['This app was not built correctly', 'यह ऐप ठीक से नहीं बनाया गया'],
  forWhom: ['For', 'किसके लिए'], everyone: ['Everyone', 'सभी'], you: ['You', 'आप'],
  leaveTitle: ['Leave without saving?', 'बिना सहेजे छोड़ें?'], leaveSub: ['What you typed will be lost.', 'आपने जो लिखा है वह मिट जाएगा।'], leaveYes: ['Leave', 'छोड़ें'], leaveNo: ['Stay here', 'यहीं रहें'],
  // ── tabs and titles ──
  home: ['Home', 'होम'], visits: ['Visits', 'मुलाक़ातें'], records: ['Records', 'रिकॉर्ड'], bills: ['Bills', 'बिल'], me: ['Profile', 'प्रोफ़ाइल'],
  book: ['Book a visit', 'मुलाक़ात बुक करें'], visit: ['Visit', 'मुलाक़ात'], move: ['Change the time', 'समय बदलें'], bill: ['Bill', 'बिल'], cards: ['Health cards', 'हेल्थ कार्ड'], family: ['Family', 'परिवार'], upload: ['Send a report', 'रिपोर्ट भेजें'],
  hospitals: ['Hospitals', 'अस्पताल'], phones: ['Signed-in phones', 'साइन इन किए हुए फ़ोन'], requests: ['Requests', 'अनुरोध'], privacy: ['Your privacy', 'आपकी निजता'],
  // ── home ──
  quickActions: ['Quick actions', 'जल्दी पहुँचें'], tagline: ['Your visits, records and bills in one place.', 'आपकी मुलाक़ातें, रिकॉर्ड और बिल एक ही जगह।'],
  hello: ['Hello, {name}', 'नमस्ते, {name}'], helloPlain: ['Hello', 'नमस्ते'],
  noHospital: ['Which hospital do you go to?', 'आप किस अस्पताल में जाते हैं?'],
  noHospitalSub: ['Choose it to see your records there, or to register for the first time.', 'वहाँ का अपना रिकॉर्ड देखने या पहली बार पंजीकरण के लिए उसे चुनें।'],
  chooseHospital: ['Choose a hospital', 'अस्पताल चुनें'],
  today: ['Today', 'आज'], nextVisits: ['Coming visits', 'आने वाली मुलाक़ातें'], noVisits: ['No visits booked', 'कोई मुलाक़ात बुक नहीं है'],
  token: ['Your token', 'आपका टोकन'], ahead: ['People before you', 'आपसे पहले लोग'],
  turnNext: ['You are next. Please stay near the room.', 'अगली बारी आपकी है। कृपया कमरे के पास रहें।'],
  turnGo: ['It is your turn. Please go to the doctor.', 'आपकी बारी है। कृपया डॉक्टर के पास जाएँ।'],
  turnCheckIn: ['Go to the front desk when you arrive, so that they know you are here.', 'पहुँचकर रिसेप्शन पर बताएँ, ताकि उन्हें पता चले कि आप आ गए हैं।'],
  unpaid: ['{n} unpaid bills', '{n} बिल बाकी हैं'], unpaidOne: ['1 unpaid bill', '1 बिल बाकी है'],
  howWas: ['How was your visit?', 'आपकी मुलाक़ात कैसी रही?'], howWasSub: ['{hospital} would like to know.', '{hospital} जानना चाहता है।'],
  // ── hospitals and joining ──
  findHospital: ['Find your hospital', 'अपना अस्पताल खोजें'], hospitalName: ['Name of the hospital', 'अस्पताल का नाम'], noneFound: ['No hospital with that name is on Swasthya', 'इस नाम का कोई अस्पताल स्वास्थ्य पर नहीं है'],
  yourHospitals: ['Your hospitals', 'आपके अस्पताल'], addHospital: ['Add another hospital', 'एक और अस्पताल जोड़ें'], patientNo: ['Patient number {no}', 'मरीज़ नंबर {no}'],
  whoAreYou: ['Who are you?', 'आप कौन हैं?'], whoAreYouSub: ['{hospital} has more than one person under your number.', '{hospital} के पास आपके नंबर पर एक से ज़्यादा लोग दर्ज हैं।'],
  notListed: ['I am not in this list', 'मैं इस सूची में नहीं हूँ'],
  yearTitle: ['Year of birth', 'जन्म का वर्ष'], yearSub: ['To protect the records of {name}, give the year they were born.', '{name} के रिकॉर्ड की सुरक्षा के लिए उनके जन्म का वर्ष बताएँ।'],
  yearWrong: ['That is not the year the hospital has. Check it, or ask the front desk.', 'अस्पताल के रिकॉर्ड में यह वर्ष नहीं है। फिर से देखें या रिसेप्शन पर पूछें।'],
  registerAt: ['Register at {hospital}', '{hospital} में पंजीकरण'], registerSub: ['As it should appear on your records.', 'जैसा आपके रिकॉर्ड में लिखा जाना चाहिए।'],
  fullName: ['Full name', 'पूरा नाम'], gender: ['Gender', 'लिंग'], male: ['Male', 'पुरुष'], female: ['Female', 'महिला'], otherGender: ['Other', 'अन्य'], birthYear: ['Year of birth', 'जन्म का साल'], register: ['Register', 'पंजीकरण करें'],
  // ── booking ──
  where: ['Hospital', 'अस्पताल'], branch: ['Branch', 'शाखा'], how: ['How', 'कैसे'], inPerson: ['At the hospital', 'अस्पताल में'], video: ['By video', 'वीडियो से'], doctor: ['Doctor', 'डॉक्टर'], anyDoctor: ['Any doctor', 'कोई भी डॉक्टर'],
  whichDay: ['Which day', 'किस दिन'], whichTime: ['Which time', 'किस समय'], morning: ['Morning', 'सुबह'], afternoon: ['Afternoon', 'दोपहर'], evening: ['Evening', 'शाम'],
  noTimes: ['No free time on this day. Try another day.', 'इस दिन कोई समय खाली नहीं है। दूसरा दिन देखें।'], firstFree: ['Find the first free day', 'पहला खाली दिन खोजें'], noneSoon: ['No free time in the next 14 days. Please call the hospital.', 'अगले 14 दिनों में कोई समय खाली नहीं है। कृपया अस्पताल को फ़ोन करें।'],
  callToBook: ['The hospital has not published times for this doctor. Please call them to book.', 'अस्पताल ने इस डॉक्टर का समय यहाँ नहीं बताया है। बुक करने के लिए फ़ोन करें।'],
  notTaking: ['{hospital} is not taking bookings through the app right now. Please call them.', '{hospital} अभी ऐप से बुकिंग नहीं ले रहा है। कृपया फ़ोन करें।'],
  reason: ['What is it about? (optional)', 'किस बारे में है? (वैकल्पिक)'], reasonHint: ['For an emergency do not book here. Go to the hospital at once or call 112.', 'आपात स्थिति में यहाँ बुक न करें। तुरंत अस्पताल जाएँ या 112 पर फ़ोन करें।'],
  confirmBook: ['Book {when}', '{when} के लिए बुक करें'], pickTime: ['Choose a time', 'समय चुनें'],
  booked: ['Your visit is booked', 'आपकी मुलाक़ात बुक हो गई है'], bookMaybe: ['No answer came back. Press the button again: it will not be booked twice.', 'कोई जवाब नहीं आया। बटन फिर दबाएँ, दो बार बुकिंग नहीं होगी।'],
  alreadyBooked: ['There is already a visit with this doctor on that day. Open it under Visits to change its time.', 'उस दिन इस डॉक्टर के साथ पहले से मुलाक़ात बुक है। समय बदलने के लिए उसे मुलाक़ातें में खोलें।'],
  tooMany: ['There are already several visits booked. Cancel one you do not need, or call the hospital.', 'पहले से कई मुलाक़ातें बुक हैं। जिसकी ज़रूरत न हो उसे रद्द करें या अस्पताल को फ़ोन करें।'],
  // ── visits ──
  coming: ['Coming', 'आने वाली'], past: ['Past', 'पुरानी'], noPast: ['No past visits', 'कोई पुरानी मुलाक़ात नहीं'],
  stSCHEDULED: ['Booked', 'बुक है'], stCHECKED_IN: ['Waiting', 'प्रतीक्षा में'], stIN_PROGRESS: ['With the doctor', 'डॉक्टर के पास'], stCOMPLETED: ['Done', 'पूरी हुई'], stCANCELLED: ['Cancelled', 'रद्द'], stNO_SHOW: ['Missed', 'नहीं पहुँचे'],
  tokenNo: ['Token {n}', 'टोकन {n}'], coveredByCard: ['Covered by the health card', 'हेल्थ कार्ड में शामिल'],
  joinVideo: ['Join the video visit', 'वीडियो मुलाक़ात में शामिल हों'], joinFrom: ['You can join from {time}.', 'आप {time} से शामिल हो सकते हैं।'], joinHint: ['Opens in your browser. Allow the camera and microphone there.', 'यह आपके ब्राउज़र में खुलेगा। वहाँ कैमरा और माइक्रोफ़ोन की अनुमति दें।'],
  joinWaiting: ['The room is open. The doctor will join you there.', 'कमरा खुल गया है। डॉक्टर वहीं आपसे जुड़ेंगे।'],
  cancelVisit: ['Cancel this visit', 'यह मुलाक़ात रद्द करें'], cancelAsk: ['Cancel this visit?', 'यह मुलाक़ात रद्द करें?'], cancelYes: ['Yes, cancel it', 'हाँ, रद्द करें'], keepIt: ['Keep it', 'रहने दें'], cancelled: ['The visit is cancelled.', 'मुलाक़ात रद्द हो गई है।'],
  refund: ['You have already paid for this visit. Please ask the hospital about the refund.', 'आप इस मुलाक़ात का भुगतान कर चुके हैं। पैसे वापस पाने के लिए अस्पताल से बात करें।'],
  moveSub: ['Now: {when}', 'अभी: {when}'], moveTo: ['Move to {when}', '{when} पर बदलें'], moved: ['The new time is saved.', 'नया समय सहेज लिया गया है।'], tooManyMoves: ['This visit has been moved 3 times. Please call the hospital to change it again.', 'इस मुलाक़ात का समय 3 बार बदला जा चुका है। फिर बदलने के लिए अस्पताल को फ़ोन करें।'],
  score: ['Would you recommend this hospital? 0 is no, 10 is very much.', 'क्या आप इस अस्पताल की सलाह दूसरों को देंगे? 0 मतलब नहीं, 10 मतलब ज़रूर।'], comment: ['Tell them more (optional)', 'कुछ और बताएँ (वैकल्पिक)'], sendFeedback: ['Send', 'भेजें'], thanks: ['Thank you. The hospital has your answer.', 'धन्यवाद। अस्पताल को आपका जवाब मिल गया है।'], thanked: ['You have already told the hospital about this visit. Thank you.', 'आप इस मुलाक़ात के बारे में पहले ही बता चुके हैं। धन्यवाद।'],
  // ── records ──
  prescriptions: ['Prescriptions', 'पर्चे'], labReports: ['Lab reports', 'जाँच रिपोर्ट'], papers: ['Papers', 'काग़ज़ात'], scanReports: ['Scans', 'स्कैन'], scanCorrected: ['This report was corrected and replaces the one you saw before. Reason: {reason}', 'यह रिपोर्ट सुधारी गई है और पहले वाली की जगह है। कारण: {reason}'],
  noRx: ['No prescriptions yet', 'अभी कोई पर्चा नहीं है'], noLab: ['No lab reports yet', 'अभी कोई जाँच रिपोर्ट नहीं है'], noLabSub: ['A report appears here once the laboratory has checked and released it.', 'प्रयोगशाला के जाँचकर जारी करने के बाद रिपोर्ट यहाँ दिखेगी।'], noPapers: ['No papers yet', 'अभी कोई काग़ज़ नहीं है'],
  days: ['{n} days', '{n} दिन'], advice: ['Advice', 'सलाह'], followUp: ['Come again on {date}', '{date} को फिर आएँ'], openPdf: ['Open the PDF', 'पीडीएफ़ खोलें'],
  range: ['Usual range {range}', 'सामान्य सीमा {range}'], corrected: ['Corrected report', 'सुधारी गई रिपोर्ट'], correctedOn: ['Corrected on {date}: {reason}', '{date} को सुधार: {reason}'], changedFrom: ['{test}: was {from}, now {to}', '{test}: पहले {from}, अब {to}'],
  low: ['below the usual range', 'सामान्य से कम'], high: ['above the usual range', 'सामान्य से ज़्यादा'], veryLow: ['far below the usual range', 'सामान्य से बहुत कम'], veryHigh: ['far above the usual range', 'सामान्य से बहुत ज़्यादा'], unusual: ['not usual', 'असामान्य'],
  askDoctor: ['What a result means for you is for your doctor to say.', 'किसी नतीजे का आपके लिए क्या मतलब है, यह आपके डॉक्टर बताएँगे।'],
  sentByYou: ['Sent by you', 'आपने भेजा'],
  // ── sending a file ──
  uploadSub: ['A photo or PDF of an old report or prescription, up to 10 MB. The hospital sees that it came from you.', 'पुरानी रिपोर्ट या पर्चे की फ़ोटो या पीडीएफ़, 10 एमबी तक। अस्पताल को दिखेगा कि यह आपने भेजा है।'], chooseFile: ['Choose a photo or PDF', 'फ़ोटो या पीडीएफ़ चुनें'], otherFile: ['Choose another file', 'दूसरी फ़ाइल चुनें'], whatIsIt: ['What is it?', 'यह क्या है?'],
  kPRESCRIPTION_SCAN: ['Prescription', 'पर्चा'], kLAB_REPORT: ['Lab report', 'जाँच रिपोर्ट'], kIMAGING: ['X-ray or scan', 'एक्स-रे या स्कैन'], kDISCHARGE_SUMMARY: ['Discharge summary', 'डिस्चार्ज सारांश'], kINSURANCE: ['Insurance', 'बीमा'], kOTHER: ['Other', 'अन्य'],
  titleOptional: ['Title (optional)', 'शीर्षक (वैकल्पिक)'], send: ['Send to the hospital', 'अस्पताल को भेजें'], fileSent: ['The hospital has your file.', 'आपकी फ़ाइल अस्पताल को मिल गई है।'], fileWaits: ['No connection. The file is kept on this phone and goes by itself later.', 'कनेक्शन नहीं है। फ़ाइल इस फ़ोन पर रखी है और बाद में अपने आप भेज दी जाएगी।'],
  fileBig: ['That file is larger than 10 MB. Take a photo of the paper instead.', 'यह फ़ाइल 10 एमबी से बड़ी है। इसकी जगह काग़ज़ की फ़ोटो लें।'], noFiles: ['This hospital does not take files through the app. Please bring them with you.', 'यह अस्पताल ऐप से फ़ाइलें नहीं लेता। कृपया उन्हें साथ लाएँ।'],
  waitingFiles: ['{n} files are waiting for a connection.', '{n} फ़ाइलें कनेक्शन का इंतज़ार कर रही हैं।'], refusedFile: ['{title} was not accepted: {why}', '{title} स्वीकार नहीं हुई: {why}'], remove: ['Remove', 'हटाएँ'],
  // ── bills ──
  noBills: ['No bills', 'कोई बिल नहीं है'], due: ['To pay', 'देना है'], total: ['Total', 'कुल'], discount: ['Discount', 'छूट'], paidSoFar: ['Paid so far', 'अब तक भुगतान'], returned: ['Returned medicines', 'लौटाई गई दवाएँ'], notYours: ['Paid by your company', 'आपकी कंपनी देगी'],
  bsUNPAID: ['Unpaid', 'बाकी'], bsPARTIAL: ['Partly paid', 'आंशिक भुगतान'], bsPAID: ['Paid', 'भुगतान हो गया'], bsREFUNDED: ['Refunded', 'पैसे वापस'], bsVOID: ['Cancelled', 'रद्द'],
  pay: ['Pay {amount} online', '{amount} ऑनलाइन दें'], payHint: ['The payment company takes the payment securely. This app never sees your card or UPI details.', 'भुगतान कंपनी सुरक्षित रूप से भुगतान लेती है। यह ऐप आपके कार्ड या यूपीआई की जानकारी कभी नहीं देखता।'],
  payWaiting: ['Waiting for the hospital to confirm the payment. This can take a few minutes.', 'अस्पताल से भुगतान की पुष्टि का इंतज़ार है। इसमें कुछ मिनट लग सकते हैं।'], payOpen: ['Open the payment page again', 'भुगतान पेज फिर खोलें'], payGot: ['The hospital has received your payment. Thank you.', 'अस्पताल को आपका भुगतान मिल गया है। धन्यवाद।'],
  payNotYet: ['No payment has arrived yet. If money has left your account, do not pay again: it usually arrives within the hour. Otherwise call the hospital.', 'अभी तक भुगतान नहीं मिला है। अगर आपके खाते से पैसे कट गए हैं तो दोबारा भुगतान न करें, आम तौर पर एक घंटे में पहुँच जाता है। नहीं तो अस्पताल को फ़ोन करें।'], checkNow: ['Check now', 'अभी जाँचें'], payAtDesk: ['Please pay at the hospital.', 'कृपया अस्पताल में भुगतान करें।'],
  mCASH: ['Cash', 'नक़द'], mUPI: ['UPI', 'यूपीआई'], mCARD: ['Card', 'कार्ड'], mOTHER: ['Payment', 'भुगतान'],
  // ── health card ──
  noCards: ['No health card yet', 'अभी कोई हेल्थ कार्ड नहीं है'], noCardsSub: ['Ask at the front desk about individual and family cards.', 'व्यक्तिगत और पारिवारिक कार्ड के बारे में रिसेप्शन पर पूछें।'], showQr: ['Show this code at the front desk.', 'रिसेप्शन पर यह कोड दिखाएँ।'], validTill: ['Valid till {date}', '{date} तक मान्य'], expired: ['The plan has ended. Renew it at the hospital.', 'प्लान ख़त्म हो गया है। अस्पताल में इसे फिर शुरू कराएँ।'], cardBlocked: ['This card is not in use. Please ask at the front desk.', 'यह कार्ड चालू नहीं है। कृपया रिसेप्शन पर पूछें।'],
  leftInPerson: ['Visits left', 'बची मुलाक़ातें'], leftVideo: ['Video visits left', 'बची वीडियो मुलाक़ातें'], members: ['For {names}', '{names} के लिए'], qrLabel: ['QR code of card {no}', 'कार्ड {no} का क्यूआर कोड'],
  // ── family ──
  rSELF: ['You', 'आप'], rSPOUSE: ['Husband or wife', 'पति या पत्नी'], rCHILD: ['Child', 'बच्चा'], rPARENT: ['Parent', 'माता या पिता'], rSIBLING: ['Brother or sister', 'भाई या बहन'], rOTHER: ['Other', 'अन्य'],
  familySub: ['Book visits and see records for people you care for.', 'जिनकी आप देखभाल करते हैं, उनके लिए मुलाक़ात बुक करें और रिकॉर्ड देखें।'], addPerson: ['Add someone', 'किसी को जोड़ें'], underNumber: ['Already at {hospital} under your number', '{hospital} में आपके नंबर पर पहले से दर्ज'], relation: ['They are your', 'वे आपके कौन हैं'],
  newPerson: ['New at this hospital', 'इस अस्पताल में नए'], otherNumberPerson: ['They have their own number there', 'वहाँ उनका अपना नंबर है'], otherNumberSub: ['The hospital checks with that person and then adds them. You will see the answer under Requests.', 'अस्पताल उस व्यक्ति से पूछकर उन्हें जोड़ेगा। जवाब अनुरोध में दिखेगा।'], theirNo: ['Their patient number, if you know it', 'उनका मरीज़ नंबर, अगर पता हो'], askHospital: ['Ask the hospital', 'अस्पताल से अनुरोध करें'], asked: ['Sent. The hospital will answer here.', 'भेज दिया गया। अस्पताल यहीं जवाब देगा।'], alreadyAsked: ['You have already asked for this. The hospital will answer here.', 'आप यह अनुरोध पहले ही कर चुके हैं। अस्पताल यहीं जवाब देगा।'],
  added: ['{name} is in your family now.', '{name} अब आपके परिवार में हैं।'], already: ['This person is already in your family.', 'यह व्यक्ति पहले से आपके परिवार में है।'], removeAsk: ['Remove {name} from your family?', '{name} को अपने परिवार से हटाएँ?'], removeSub: ['You will no longer see their records or book for them. Their records at the hospital stay as they are.', 'आप उनका रिकॉर्ड नहीं देख पाएँगे और उनके लिए बुक नहीं कर पाएँगे। अस्पताल में उनका रिकॉर्ड वैसा ही रहेगा।'],
  // ── me ──
  appearance: ['Appearance', 'दिखावट'], themeSystem: ['Phone', 'फ़ोन जैसा'], themeLight: ['Light', 'हल्का'], themeDark: ['Dark', 'गहरा'],
spGeneral: ['General physician', 'सामान्य चिकित्सक'], spChildren: ['Paediatrician', 'बाल रोग विशेषज्ञ'], spSurgeon: ['General surgeon', 'जनरल सर्जन'], spAnaesthesia: ['Anaesthetist', 'निश्चेतना विशेषज्ञ'], spGynae: ['Gynaecologist', 'स्त्री रोग विशेषज्ञ'], spOrtho: ['Orthopaedic surgeon', 'हड्डी रोग विशेषज्ञ'], spCardio: ['Cardiologist', 'हृदय रोग विशेषज्ञ'], spSkin: ['Dermatologist', 'त्वचा रोग विशेषज्ञ'], spEnt: ['ENT specialist', 'कान, नाक, गला विशेषज्ञ'], spEye: ['Eye specialist', 'नेत्र विशेषज्ञ'], spDental: ['Dentist', 'दंत चिकित्सक'], spNeuro: ['Neurologist', 'तंत्रिका रोग विशेषज्ञ'], spPsych: ['Psychiatrist', 'मनोरोग विशेषज्ञ'], feeAtDesk: ['Fee at the desk', 'शुल्क काउंटर पर'], perVisit: ['per visit', 'प्रति मुलाक़ात'],
  file: ['Document', 'दस्तावेज़'],
cardPlan: ['Health card', 'हेल्थ कार्ड'],
buyAt: ['Buy a card at {hospital}', '{hospital} से कार्ड खरीदें'],
noCardsBuy: ['Choose a plan below. It gives free visits for its whole period.', 'नीचे से कोई प्लान चुनें। पूरी अवधि में मुफ़्त विज़िट मिलती हैं।'],
forMonths: ['Valid for {n} months', '{n} महीने तक मान्य'],
freeVisits: ['Free for each person: {inPerson} visits at the hospital and {tele} video visits', 'हर व्यक्ति के लिए मुफ़्त: अस्पताल में {inPerson} और वीडियो पर {tele} विज़िट'],
planPrice: ['Plan price', 'प्लान की कीमत'],
cardFee: ['Card fee, paid once', 'कार्ड शुल्क, एक ही बार'],
whoOnCard: ['Who else is on the card? Up to {n} people with you.', 'कार्ड पर और कौन है? आपको मिलाकर {n} लोग तक।'],
cardRules: ['The card starts when its bill is paid. A free visit is counted when you arrive at the hospital.', 'बिल चुकाने पर कार्ड शुरू होता है। अस्पताल पहुँचने पर मुफ़्त विज़िट गिनी जाती है।'],
buyNow: ['Buy for {amount}', '{amount} में खरीदें'],
cardUnpaid: ['This card is not paid for yet, so it gives no free visits.', 'इस कार्ड का भुगतान बाकी है, इसलिए मुफ़्त विज़िट नहीं मिलेंगी।'],
payToStart: ['Pay to start the card', 'कार्ड शुरू करने के लिए भुगतान करें'],
freeWithCard: ['Free with your {plan}. {n} left for this kind of visit.', 'आपके {plan} से मुफ़्त। इस तरह की {n} विज़िट बाकी हैं।'],
prevMonth: ['Previous month', 'पिछला महीना'],
nextMonth: ['Next month', 'अगला महीना'],
pickMonth: ['Month', 'महीना'],
pickYear: ['Year', 'साल'],
changeDay: ['Tap to change the day', 'दिन बदलने के लिए दबाएँ'],
stPENDING_PAYMENT: ['Not paid yet', 'भुगतान बाक़ी'],
  payToConfirm: ['Pay to confirm your visit', 'मुलाक़ात पक्की करने के लिए भुगतान करें'],
  holdNote: ['This time is held until {time}. It is booked only after you pay.', 'यह समय {time} तक रोका गया है। भुगतान के बाद ही बुकिंग होगी।'],
  continuePay: ['Continue to pay {amount}', '{amount} के भुगतान पर जाएँ'],
stepOf: ['Step {n} of {total}', '{total} में से चरण {n}'], bookDoctor: ['Choose a doctor', 'डॉक्टर चुनें'], bookTime: ['Date and time', 'तारीख़ और समय'], bookConfirm: ['Confirm visit', 'मुलाक़ात पक्की करें'], consultFee: ['Consultation fee', 'परामर्श शुल्क'], bookingCharge: ['Booking charge', 'बुकिंग शुल्क'], atHospital: ['To pay at the hospital', 'अस्पताल में देना है'], bookingNote: ['The booking charge is part of the fee, not extra. You get a receipt for it, and only the rest is paid at the hospital.', 'बुकिंग शुल्क परामर्श शुल्क का हिस्सा है, अलग से नहीं। इसकी रसीद मिलती है और अस्पताल में सिर्फ़ बाक़ी देना होता है।'], payBooking: ['Pay booking charge {amount}', 'बुकिंग शुल्क {amount} दें'], payLater: ['Pay later', 'बाद में दें'], viewBill: ['View bill', 'बिल देखें'], receipt: ['Receipt', 'रसीद'], decades: ['Other years', 'दूसरे साल'], preferences: ['Preferences', 'पसंद'], patientNoIs: ['Patient no. {no}', 'मरीज़ संख्या {no}'],
  language: ['Language', 'भाषा'], reminders: ['Reminders', 'याद दिलाना'], remindersSub: ['Messages about coming visits and follow-ups', 'आने वाली मुलाक़ातों और दोबारा आने के बारे में संदेश'], pushOn: ['Turn on notifications on this phone', 'इस फ़ोन पर सूचनाएँ चालू करें'], pushOff: ['Notifications are switched off in the phone settings.', 'फ़ोन की सेटिंग में सूचनाएँ बंद हैं।'],
  safety: ['Safety', 'सुरक्षा'], lock: ['Lock this app', 'इस ऐप को लॉक करें'], lockSub: ['Ask for the fingerprint, face or phone PIN', 'फ़िंगरप्रिंट, चेहरा या फ़ोन पिन माँगें'], lockNone: ['Set a screen lock on this phone first', 'पहले इस फ़ोन पर स्क्रीन लॉक लगाएँ'],
  phonesSub: ['End the sign-in on a lost phone', 'खोए हुए फ़ोन से साइन आउट करें'], thisPhone: ['This phone', 'यह फ़ोन'], aPhone: ['A phone', 'एक फ़ोन'], phoneTimes: ['Signed in {since}, last used {used}', '{since} को साइन इन, आख़िरी बार {used}'], endIt: ['Sign it out', 'साइन आउट करें'], endAsk: ['Sign out {device}?', '{device} से साइन आउट करें?'],
  signOut: ['Sign out', 'साइन आउट'], signOutAsk: ['Sign out?', 'साइन आउट करें?'], signOutSub: ['What is saved on this phone is removed. Your records at the hospital stay.', 'इस फ़ोन पर सहेजी गई जानकारी हटा दी जाएगी। अस्पताल में आपका रिकॉर्ड रहेगा।'], signOutFiles: ['{n} files have not been sent. They stay locked on this phone and go when you sign in here again within 24 hours.', '{n} फ़ाइलें भेजी नहीं गई हैं। वे इस फ़ोन पर लॉक रहेंगी और 24 घंटे के अंदर यहाँ फिर साइन इन करने पर भेजी जाएँगी।'], stay: ['Stay', 'रुकें'],
  // ── deleting the account ──
  deleteAccount: ['Delete my app account', 'मेरा ऐप खाता मिटाएँ'], deleteAccountSub: ['At once, on every phone', 'तुरंत, हर फ़ोन से'],
  whatGoes: ['What is deleted', 'क्या मिटेगा'], whatGoesSub: ['Your sign-in, your name and number in the app, the list of your family and hospitals, waiting requests, and what is saved on this phone. You are signed out on every phone. Bookings stay; cancel them first if you will not come.', 'आपका साइन इन, ऐप में आपका नाम और नंबर, आपके परिवार और अस्पतालों की सूची, रुके हुए अनुरोध, और इस फ़ोन पर सहेजी गई जानकारी। आप हर फ़ोन से साइन आउट हो जाएँगे। बुकिंग बनी रहेंगी; न आना हो तो पहले उन्हें रद्द करें।'],
  hospitalKeeps: ['What the hospital must keep', 'अस्पताल को क्या रखना होता है'], hospitalKeepsSub: ['Medical records and bills are kept by the hospital that treated you, for as long as the law asks. For a copy, a correction or a question about them, ask in Requests before you delete the account, or call the hospital.', 'मेडिकल रिकॉर्ड और बिल वह अस्पताल रखता है जिसने आपका इलाज किया, जब तक क़ानून कहता है। उनकी प्रति, सुधार या सवाल के लिए खाता मिटाने से पहले अनुरोध पेज पर पूछें, या अस्पताल को फ़ोन करें।'],
  deleteCodeWhy: ['To make sure it is you, we send a code to your number first.', 'यह पक्का करने के लिए कि यह आप ही हैं, हम पहले आपके नंबर पर एक कोड भेजेंगे।'], deleteAsk: ['Delete your account now?', 'अभी अपना खाता मिटाएँ?'], deleteAskSub: ['This cannot be undone. You can make a new account later with the same number.', 'इसे वापस नहीं किया जा सकता। बाद में इसी नंबर से नया खाता बनाया जा सकता है।'], deleteYes: ['Delete it', 'मिटाएँ'],
  accountGone: ['Your app account is deleted.', 'आपका ऐप खाता मिटा दिया गया है।'], keptForWork: ['You also work at a hospital with this number. That sign-in stays; ask your administrator if it should end.', 'इसी नंबर से आप किसी अस्पताल में काम भी करते हैं। वह साइन इन बना रहेगा; उसे बंद कराना हो तो अपने एडमिन से कहें।'],
  // ── requests and privacy ──
  requestsSub: ['A person at the hospital reads these and answers here.', 'अस्पताल का कोई व्यक्ति इन्हें पढ़कर यहीं जवाब देगा।'], noRequests: ['No requests', 'कोई अनुरोध नहीं'], newRequest: ['Ask for something', 'कुछ अनुरोध करें'],
  qFAMILY_LINK: ['Add {name} to my family', '{name} को मेरे परिवार में जोड़ें'], qDATA_COPY: ['A copy of my records', 'मेरे रिकॉर्ड की प्रति'], qCORRECTION: ['Correct something in my record', 'मेरे रिकॉर्ड में कुछ सुधारें'], qCLOSE_ACCOUNT: ['Close my app account', 'मेरा ऐप खाता बंद करें'],
  sOPEN: ['Waiting for an answer', 'जवाब का इंतज़ार'], sDONE: ['Done', 'हो गया'], sREFUSED: ['Refused', 'अस्वीकार'], sWITHDRAWN: ['Taken back', 'वापस लिया'], withdraw: ['Take it back', 'वापस लें'], answer: ['Answer: {text}', 'जवाब: {text}'],
  noteCorrection: ['What is wrong, and what should it be?', 'क्या गलत है और क्या होना चाहिए?'], noteAny: ['Anything to add (optional)', 'कुछ और (वैकल्पिक)'], closeWarn: ['You will be signed out everywhere and your family links end. The hospital must keep your medical records for the time the law asks, so they stay with the hospital.', 'आप हर जगह से साइन आउट हो जाएँगे और परिवार के जुड़ाव हट जाएँगे। क़ानून के अनुसार अस्पताल को आपका मेडिकल रिकॉर्ड तय समय तक रखना होता है, इसलिए वह अस्पताल के पास रहेगा।'],
  p1t: ['What this phone keeps', 'यह फ़ोन क्या रखता है'], p1: ['The visits, records, bills and cards you last looked at, for up to 30 days, so that you can see them without a connection. They are locked with a key that stays in this phone. Signing out removes them.', 'आपने पिछली बार जो मुलाक़ातें, रिकॉर्ड, बिल और कार्ड देखे, वे 30 दिन तक रखे जाते हैं ताकि आप बिना कनेक्शन के उन्हें देख सकें। वे ऐसी चाबी से लॉक हैं जो इसी फ़ोन में रहती है। साइन आउट करने पर वे हट जाते हैं।'],
  p2t: ['What the hospital keeps', 'अस्पताल क्या रखता है'], p2: ['Your medical records belong to the hospital that treats you, and to you. Each hospital sees only its own. When you open a paper in the app, the hospital keeps a note of it.', 'आपका मेडिकल रिकॉर्ड आपका और आपका इलाज करने वाले अस्पताल का है। हर अस्पताल केवल अपना रिकॉर्ड देखता है। जब आप ऐप में कोई काग़ज़ खोलते हैं तो अस्पताल में इसका लेखा रहता है।'],
  p3t: ['Who can see your records here', 'यहाँ आपका रिकॉर्ड कौन देख सकता है'], p3: ['Anyone who can receive a code on your mobile number can sign in as you. If you change your number, tell the hospital. Look at Signed-in phones from time to time.', 'जिसे आपके मोबाइल नंबर पर कोड मिल सकता है, वह आपके नाम से साइन इन कर सकता है। नंबर बदलें तो अस्पताल को बताएँ। समय-समय पर साइन इन किए हुए फ़ोन देखते रहें।'],
  p4t: ['No advertising, no tracking', 'कोई विज्ञापन नहीं, कोई पीछा नहीं'], p4: ['This app has no advertisements and gives nothing about you to advertisers.', 'इस ऐप में कोई विज्ञापन नहीं है और यह आपकी कोई जानकारी विज्ञापन देने वालों को नहीं देता।'],
  p5t: ['Your rights', 'आपके अधिकार'], p5: ['You can ask the hospital for a copy of your records or for a correction. Use Requests, or speak to the front desk. You can delete this account yourself, under Profile.', 'आप अस्पताल से अपने रिकॉर्ड की प्रति या सुधार माँग सकते हैं। अनुरोध पेज का इस्तेमाल करें या रिसेप्शन पर बात करें। यह खाता आप ख़ुद मिटा सकते हैं।'],
} as const satisfies Record<string, readonly [string, string]>

export type Key = keyof typeof STRINGS
export type Lang = 'en' | 'hi' | 'te'
/** Each language by its own name, so that a person finds theirs whatever the app is showing. */
export const LANGS: { value: Lang; label: string }[] = [{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }, { value: 'te', label: 'తెలుగు' }]
export const say = (lang: Lang, key: Key, vars: Record<string, string | number> = {}): string => (lang === 'te' ? TELUGU[key] : STRINGS[key][lang === 'hi' ? 1 : 0]).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))

/** What went wrong, in the person's language. The server's own sentences are English; the ones a patient can meet have a code that is translated here. */
const BY_CODE: Partial<Record<string, Key>> = { ALREADY_BOOKED: 'alreadyBooked', TOO_MANY_BOOKINGS: 'tooMany', TOO_MANY_MOVES: 'tooManyMoves', WRONG_YEAR: 'yearWrong', WRONG_CODE: 'codeWrong', NO_FILES: 'noFiles', ALREADY_ASKED: 'alreadyAsked', MAINTENANCE: 'maintenance' }
export function sayError(lang: Lang, e: { message: string; code?: string; unreachable?: boolean; status?: number; body?: Record<string, unknown> }): string {
  if (e.unreachable) return say(lang, 'noAnswer')
  const wait = e.body?.['retryAfterSeconds']
  if (e.status === 429 && typeof wait === 'number') return say(lang, 'waitMinutes', { n: Math.max(1, Math.ceil(wait / 60)) })
  const key = e.code ? BY_CODE[e.code] : undefined
  if (key) return say(lang, key)
  return lang === 'en' ? e.message : `${say(lang, 'failed')} ${e.message}`
}
