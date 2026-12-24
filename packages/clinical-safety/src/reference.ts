// What the checker knows about medicines: common ingredients, their WHO ATC codes, and the drug classes people are allergic to.
//
// Codes: Anatomical Therapeutic Chemical (ATC) classification, WHO Collaborating Centre for Drug Statistics Methodology,
// https://atcddd.fhi.no/atc_ddd_index/. The index itself could not be opened from where this table was built, so every code below was
// checked on 24 Dec 2026 against the published per-group lists that reproduce it (en.wikipedia.org/wiki/ATC_code_J01 and its siblings).
// Compare it with the current index before clinical use. An ingredient that could not be checked was left out: the checker then says
// "could not be checked" instead of guessing. Brand names are left out for the same reason; a medicine needs its generic name filled in.
//
// This is a class-membership list, not a formulary and not an interaction dataset.
export const REFERENCE_VERSION = "atc-2026-12-24";

/** name | ATC codes | other spellings. No code means the index only lists the substance inside combinations. */
const INGREDIENTS_TEXT = `
penicillin (type not stated)|J01C|penicillin;penicillins
ampicillin|J01CA01,S01AA19|ampicilline
amoxicillin|J01CA04|amoxycillin;amoxicilline;amoxycilline
piperacillin|J01CA12|
ticarcillin|J01CA13|
benzylpenicillin|J01CE01,S01AA14|benzyl penicillin;penicillin g;crystalline penicillin
phenoxymethylpenicillin|J01CE02|phenoxymethyl penicillin;penicillin v
benzathine benzylpenicillin|J01CE08|benzathine penicillin;penicillin g benzathine;benzathine penicillin g;benzathine benzyl penicillin
procaine benzylpenicillin|J01CE09|procaine penicillin;procaine benzyl penicillin
dicloxacillin|J01CF01|
cloxacillin|J01CF02|
oxacillin|J01CF04|
flucloxacillin|J01CF05|
clavulanic acid||clavulanate;clavulanate potassium;potassium clavulanate;clavulanic
sulbactam|J01CG01|
tazobactam|J01CG02|
cefalexin|J01DB01|cephalexin
cefazolin|J01DB04|cephazolin
cefadroxil|J01DB05|cephadroxil
cefradine|J01DB09|cephradine
cefoxitin|J01DC01|
cefuroxime|J01DC02,S01AA27|
cefaclor|J01DC04|
cefprozil|J01DC10|
cefotaxime|J01DD01|
ceftazidime|J01DD02|
ceftriaxone|J01DD04|
cefixime|J01DD08|
cefoperazone|J01DD12|
cefpodoxime|J01DD13|
ceftibuten|J01DD14|
cefdinir|J01DD15|
cefditoren|J01DD16|
cefepime|J01DE01|
cefpirome|J01DE02|
ceftaroline|J01DI02|ceftaroline fosamil
aztreonam|J01DF01|
meropenem|J01DH02|
ertapenem|J01DH03|
doripenem|J01DH04|
imipenem|J01DH51|
faropenem|J01DI03|
cilastatin||
trimethoprim|J01EA01|
sulfamethoxazole|J01EC01|sulphamethoxazole;sulfamethoxazol
sulfadiazine|J01EC02|sulphadiazine
silver sulfadiazine|D06BA01|silver sulphadiazine
sulfacetamide|S01AB04|sulphacetamide
sulfadoxine|P01BF09|sulphadoxine
sulfasalazine|A07EC01|sulphasalazine
erythromycin|J01FA01,S01AA17|
roxithromycin|J01FA06|
clarithromycin|J01FA09|
azithromycin|J01FA10,S01AA26|
clindamycin|J01FF01|
lincomycin|J01FF02|
streptomycin|J01GA01,A07AA04|
tobramycin|J01GB01,S01AA12|
gentamicin|J01GB03,S01AA11,D06AX07|gentamycin
kanamycin|J01GB04,A07AA08,S01AA24|
neomycin|J01GB05,A07AA01,D06AX04,S01AA03|
amikacin|J01GB06,D06AX12,S01AA21|
netilmicin|J01GB07,S01AA23|
framycetin|S01AA07,R01AX08|
ofloxacin|J01MA01,S01AE01|
ciprofloxacin|J01MA02,S01AE03|
norfloxacin|J01MA06,S01AE02|
lomefloxacin|J01MA07,S01AE04|
sparfloxacin|J01MA09|
levofloxacin|J01MA12,S01AE05|
moxifloxacin|J01MA14,S01AE07|
gemifloxacin|J01MA15|
gatifloxacin|J01MA16,S01AE06|
prulifloxacin|J01MA17|
besifloxacin|S01AE08|
nalidixic acid|J01MB02|
doxycycline|J01AA02|
oxytetracycline|J01AA06,D06AA03,S01AA04|
tetracycline|J01AA07,D06AA04,S01AA09|
minocycline|J01AA08|
tigecycline|J01AA12|
chloramphenicol|J01BA01,D06AX02,S01AA01|
vancomycin|J01XA01,A07AA09,S01AA28|
teicoplanin|J01XA02|
colistin|J01XB01,A07AA10|colistimethate;colistimethate sodium;colistin sulphate;colistin sulfate
polymyxin b|J01XB02,A07AA05,S01AA18|polymixin b
fusidic acid|J01XC01,D06AX01,S01AA13|sodium fusidate;fusidate;fusidate sodium
metronidazole|J01XD01,P01AB01,D06BX01|
tinidazole|J01XD02,P01AB02|
ornidazole|J01XD03,P01AB03|
secnidazole|P01AB07|
satranidazole|P01AB08|
nitrofurantoin|J01XE01|
fosfomycin|J01XX01|
methenamine|J01XX05|hexamine;hexamine hippurate;methenamine hippurate;methenamine mandelate
linezolid|J01XX08|
daptomycin|J01XX09|
mupirocin|D06AX09,R01AX06|
bacitracin|J01XX10,D06AX05,S01AA32|
rifaximin|A07AA11,D06AX11|
rifampicin|J04AB02|rifampin
rifabutin|J04AB04|
rifapentine|J04AB05|
isoniazid|J04AC01|isoniazide;inh
pyrazinamide|J04AK01|
ethambutol|J04AK02|
cycloserine|J04AB01|
ethionamide|J04AD03|
bedaquiline|J04AK05|
delamanid|J04AK06|
clofazimine|J04BA01|
dapsone|J04BA02|
fluconazole|J02AC01,D01AC15|
itraconazole|J02AC02|
voriconazole|J02AC03|
posaconazole|J02AC04|
ketoconazole|J02AB02,D01AC08|
miconazole|J02AB01,D01AC02,A07AC01|
clotrimazole|D01AC01|
econazole|D01AC03|
oxiconazole|D01AC11|
sertaconazole|D01AC14|
eberconazole|D01AC17|
luliconazole|D01AC18|
terbinafine|D01BA02,D01AE15|
griseofulvin|D01BA01,D01AA08|
ciclopirox|D01AE14|ciclopirox olamine
amorolfine|D01AE16|
nystatin|A07AA02,D01AA01|
amphotericin b|J02AA01,A07AA07|amphotericin
caspofungin|J02AX04|
micafungin|J02AX05|
aciclovir|J05AB01,D06BB03,S01AD03|acyclovir
valaciclovir|J05AB11|valacyclovir
famciclovir|J05AB09|famcyclovir
ganciclovir|J05AB06,S01AD09|gancyclovir
valganciclovir|J05AB14|valgancyclovir
remdesivir|J05AB16|
oseltamivir|J05AH02|
zidovudine|J05AF01|
lamivudine|J05AF05|
abacavir|J05AF06|
tenofovir disoproxil|J05AF07|tenofovir;tenofovir disoproxil fumarate
tenofovir alafenamide|J05AF13|
emtricitabine|J05AF09|
entecavir|J05AF10|
chloroquine|P01BA01|
hydroxychloroquine|P01BA02|
primaquine|P01BA03|
proguanil|P01BB01|
quinine|P01BC01|
mefloquine|P01BC02|
pyrimethamine|P01BD01|
artemether|P01BE02|
artesunate|P01BE03|
lumefantrine|P01BF01|
atovaquone|P01AX06|
nitazoxanide|P01AX11|
diloxanide|P01AC01|diloxanide furoate
albendazole|P02CA03|
mebendazole|P02CA01|
ivermectin|P02CF01|
praziquantel|P02BA01|
diethylcarbamazine|P02CB02|
levamisole|P02CE01|
niclosamide|P02DA01|
paracetamol|N02BE01|acetaminophen;paracetmol
acetylsalicylic acid|N02BA01,B01AC06|aspirin;acetyl salicylic acid;asprin
salicylic acid|D01AE12,S01BC08|
metamizole|N02BB02|dipyrone;metamizol;analgin
propyphenazone|N02BB04|
phenylbutazone|M01AA01,M02AA01|
ibuprofen|M01AE01,M02AA13,C01EB16|
naproxen|M01AE02,M02AA12|
ketoprofen|M01AE03,M02AA10|
flurbiprofen|M01AE09,M02AA19,S01BC04|
dexibuprofen|M01AE14|
dexketoprofen|M01AE17,M02AA27|
loxoprofen|M01AE19,M02AA31|
diclofenac|M01AB05,M02AA15,S01BC03|
aceclofenac|M01AB16,M02AA25|
indometacin|M01AB01,M02AA23,S01BC01,C01EB03|indomethacin
etodolac|M01AB08|
ketorolac|M01AB15,S01BC05|
piroxicam|M01AC01,M02AA07,S01BC06|
tenoxicam|M01AC02|
lornoxicam|M01AC05|
meloxicam|M01AC06|
mefenamic acid|M01AG01|mefenemic acid
tolfenamic acid|M01AG02|
celecoxib|M01AH01|
parecoxib|M01AH04|
etoricoxib|M01AH05|
polmacoxib|M01AH07|
nabumetone|M01AX01|
nimesulide|M01AX17,M02AA26|
nepafenac|S01BC10|
bromfenac|S01BC11|
diacerein|M01AX21|
glucosamine|M01AX05|
chondroitin|M01AX25|chondroitin sulfate;chondroitin sulphate
morphine|N02AA01|
codeine|R05DA04|
oxycodone|N02AA05|
pethidine|N02AB02|meperidine
fentanyl|N02AB03,N01AH01|
dextropropoxyphene|N02AC04|propoxyphene
pentazocine|N02AD01|
buprenorphine|N02AE01|
butorphanol|N02AF01|
nalbuphine|N02AF02|
tramadol|N02AX02|
tapentadol|N02AX06|
gabapentin|N02BF01|
pregabalin|N02BF02|
sumatriptan|N02CC01|
rizatriptan|N02CC04|
ergotamine|N02CA02|
allopurinol|M04AA01|
febuxostat|M04AA03|
probenecid|M04AB01|
colchicine|M04AC01|
chlorzoxazone|M03BB03|
methocarbamol|M03BA03|
baclofen|M03BX01|
tizanidine|M03BX02|
tolperisone|M03BX04|
thiocolchicoside|M03BX05|
cyclobenzaprine|M03BX08|
eperisone|M03BX09|
omeprazole|A02BC01|
pantoprazole|A02BC02|
lansoprazole|A02BC03|
rabeprazole|A02BC04|
esomeprazole|A02BC05|
dexlansoprazole|A02BC06|
dexrabeprazole|A02BC07|
vonoprazan|A02BC08|
ilaprazole|A02BC11|
cimetidine|A02BA01|
ranitidine|A02BA02|
famotidine|A02BA03|
nizatidine|A02BA04|
misoprostol|A02BB01|
sucralfate|A02BX02|
bismuth subcitrate|A02BX05|colloidal bismuth subcitrate
magnesium hydroxide|A02AA04|
aluminium hydroxide|A02AB01|aluminum hydroxide;dried aluminium hydroxide;dried aluminum hydroxide
magaldrate|A02AD02|
calcium carbonate|A02AC01,A12AA04|calcium
simeticone|A03AX13|simethicone;dimeticone;dimethicone
domperidone|A03FA03|
metoclopramide|A03FA01|
itopride|A03FA07|
cinitapride|A03FA08|
mosapride|A03FA09|
acotiamide|A03FA10|
levosulpiride|N05AL07|levosulpride
ondansetron|A04AA01|
granisetron|A04AA02|
palonosetron|A04AA05|
aprepitant|A04AD12|
dicycloverine|A03AA07|dicyclomine
mebeverine|A03AA04|
trimebutine|A03AA05|
drotaverine|A03AD02|
glycopyrronium|A03AB02,R03BB06|glycopyrrolate;glycopyrronium bromide
atropine|A03BA01|
butylscopolamine|A03BB01|hyoscine butylbromide;hyoscine butyl bromide;scopolamine butylbromide
loperamide|A07DA03|
diphenoxylate|A07DA01|
racecadotril|A07XA04|
mesalazine|A07EC02|mesalamine
lactulose|A06AD11|
bisacodyl|A06AB02,A06AG02|
sodium picosulfate|A06AB08|sodium picosulphate;picosulfate;picosulphate
ispaghula|A06AC01|isabgol;psyllium;psyllium husk;ispaghula husk
macrogol|A06AD15|polyethylene glycol;peg 3350
docusate|A06AA02,A06AG10|docusate sodium
liquid paraffin|A06AA01|
prucalopride|A06AX05|
ursodeoxycholic acid|A05AA02|ursodiol
metformin|A10BA02|
glibenclamide|A10BB01|glyburide
glipizide|A10BB07|
gliclazide|A10BB09|
glimepiride|A10BB12|
acarbose|A10BF01|
voglibose|A10BF03|
pioglitazone|A10BG03|
sitagliptin|A10BH01|
vildagliptin|A10BH02|
saxagliptin|A10BH03|
alogliptin|A10BH04|
linagliptin|A10BH05|
gemigliptin|A10BH06|
evogliptin|A10BH07|
teneligliptin|A10BH08|
liraglutide|A10BJ02|
dulaglutide|A10BJ05|
semaglutide|A10BJ06|
dapagliflozin|A10BK01|
canagliflozin|A10BK02|
empagliflozin|A10BK03|
ertugliflozin|A10BK04|
repaglinide|A10BX02|
nateglinide|A10BX03|
insulin (human)|A10AB01,A10AC01,A10AD01|human insulin;insulin human;soluble insulin;regular insulin;insulin regular;insulin isophane;isophane insulin;nph insulin
insulin lispro|A10AB04,A10AC04,A10AD04|
insulin aspart|A10AB05,A10AD05|
insulin glulisine|A10AB06|
insulin glargine|A10AE04|
insulin detemir|A10AE05|
insulin degludec|A10AE06|
levothyroxine|H03AA01|thyroxine;l thyroxine;thyroxine sodium;levothyroxine sodium
liothyronine|H03AA02|
propylthiouracil|H03BA02|
carbimazole|H03BB01|
thiamazole|H03BB02|methimazole
fludrocortisone|H02AA02|
betamethasone|H02AB01,D07AC01,R01AD06,S01BA06|
dexamethasone|H02AB02,D07AB19,S01BA01,R01AD03|
methylprednisolone|H02AB04,D07AA01|
prednisolone|H02AB06,D07AA03,S01BA04,A07EA01,R01AD02|
prednisone|H02AB07|
triamcinolone|H02AB08,D07AB09,R01AD11,S01BA05|
hydrocortisone|H02AB09,D07AA02,S01BA02,A07EA02|
deflazacort|H02AB13|
clobetasol|D07AD01,S01BA17|
amlodipine|C08CA01|
felodipine|C08CA02|
nifedipine|C08CA05|
nimodipine|C08CA06|
lercanidipine|C08CA13|
cilnidipine|C08CA14|
benidipine|C08CA15|
levamlodipine|C08CA17|s amlodipine;levoamlodipine
verapamil|C08DA01|
diltiazem|C08DB01|
captopril|C09AA01|
enalapril|C09AA02|
lisinopril|C09AA03|
perindopril|C09AA04|
ramipril|C09AA05|
losartan|C09CA01|
valsartan|C09CA03|
irbesartan|C09CA04|
candesartan|C09CA06|candesartan cilexetil
telmisartan|C09CA07|
olmesartan|C09CA08|olmesartan medoxomil
azilsartan|C09CA09|azilsartan medoxomil
sacubitril||
propranolol|C07AA05|
sotalol|C07AA07|
metoprolol|C07AB02|
atenolol|C07AB03|
bisoprolol|C07AB07|
esmolol|C07AB09|
nebivolol|C07AB12|
labetalol|C07AG01|
carvedilol|C07AG02|
hydrochlorothiazide|C03AA03|
chlortalidone|C03BA04|chlorthalidone
metolazone|C03BA08|
indapamide|C03BA11|
furosemide|C03CA01|frusemide
torasemide|C03CA04|torsemide
spironolactone|C03DA01|
eplerenone|C03DA04|
finerenone|C03DA05|
amiloride|C03DB01|
tolvaptan|C03XA01|
acetazolamide|S01EC01|
simvastatin|C10AA01|
pravastatin|C10AA03|
atorvastatin|C10AA05|
rosuvastatin|C10AA07|
pitavastatin|C10AA08|
gemfibrozil|C10AB04|
fenofibrate|C10AB05|
ezetimibe|C10AX09|
bempedoic acid|C10AX15|
digoxin|C01AA05|
amiodarone|C01BD01|
dopamine|C01CA04|
dobutamine|C01CA07|
norepinephrine|C01CA03|noradrenaline
epinephrine|C01CA24,R03AA01,R01AA14|adrenaline
phenylephrine|C01CA06,R01AA04,R01AB01,R01BA03|
ephedrine|C01CA26,R01AA03,R03CA02|
glyceryl trinitrate|C01DA02|nitroglycerin;nitroglycerine
isosorbide dinitrate|C01DA08|
isosorbide mononitrate|C01DA14|isosorbide 5 mononitrate
nicorandil|C01DX16|
adenosine|C01EB10|
trimetazidine|C01EB15|
ivabradine|C01EB17|
ranolazine|C01EB18|
ubidecarenone|C01EB09|coenzyme q10;ubiquinone
methyldopa|C02AB01|alpha methyldopa
clonidine|C02AC01,N02CX02|
moxonidine|C02AC05|
prazosin|C02CA01|
doxazosin|C02CA04|
hydralazine|C02DB02|
bosentan|C02KX01|
warfarin|B01AA03|
acenocoumarol|B01AA07|nicoumalone
heparin|B01AB01|
dalteparin|B01AB04|
enoxaparin|B01AB05|
fondaparinux|B01AX05|
clopidogrel|B01AC04|
dipyridamole|B01AC07|
prasugrel|B01AC22|
cilostazol|B01AC23|
ticagrelor|B01AC24|
streptokinase|B01AD01|
tenecteplase|B01AD11|
dabigatran|B01AE07|dabigatran etexilate
rivaroxaban|B01AF01|
apixaban|B01AF02|
edoxaban|B01AF03|
tranexamic acid|B02AA02|
etamsylate|B02BX01|ethamsylate
phytomenadione|B02BA01|vitamin k1;phytonadione
salbutamol|R03AC02,R03CC02|albuterol
terbutaline|R03AC03,R03CC03|
salmeterol|R03AC12|
formoterol|R03AC13,R03CC15|
indacaterol|R03AC18|
beclometasone|R03BA01,R01AD01,D07AC15,A07EA07|beclomethasone
budesonide|R03BA02,R01AD05,A07EA06,D07AC09|
fluticasone|R03BA05,R01AD08,D07AC17|
mometasone|R03BA07,R01AD09,D07AC13|
ciclesonide|R03BA08,R01AD13|
ipratropium|R03BB01,R01AX03|ipratropium bromide
tiotropium|R03BB04|tiotropium bromide
theophylline|R03DA04|
aminophylline|R03DA05|
doxofylline|R03DA11|doxophylline
montelukast|R03DC03|
roflumilast|R03DX07|
omalizumab|R03DX05|
guaifenesin|R05CA03|guaiphenesin
acetylcysteine|R05CB01|n acetylcysteine;n acetyl cysteine
bromhexine|R05CB02|
carbocisteine|R05CB03|carbocysteine
ambroxol|R05CB06|
dextromethorphan|R05DA09|
levodropropizine|R05DB27|
oxymetazoline|R01AA05,R01AB07|
xylometazoline|R01AA07,R01AB06|
naphazoline|R01AA08,R01AB02|
azelastine|R01AC03,R06AX19|
olopatadine|R01AC08|
pseudoephedrine|R01BA02|
diphenhydramine|R06AA02,N01BX06|
doxylamine|R06AA09|
dimenhydrinate|R06AA11|
chlorphenamine|R06AB04|chlorpheniramine;chlorpheniramine maleate
pheniramine|R06AB05|
mepyramine|R06AC01|pyrilamine
promethazine|R06AD02|
meclozine|R06AE05|meclizine
cetirizine|R06AE07|
levocetirizine|R06AE09|levocetrizine
cyproheptadine|R06AX02|
triprolidine|R06AX07|
loratadine|R06AX13|
ketotifen|R06AX17|
ebastine|R06AX22|
fexofenadine|R06AX26|
desloratadine|R06AX27|
rupatadine|R06AX28|
bilastine|R06AX29|
hydroxyzine|N05BB01|
betahistine|N07CA01|
cinnarizine|N07CA02,N06DX12|
flunarizine|N07CA03|
phenobarbital|N03AA02|phenobarbitone
phenytoin|N03AB02|
fosphenytoin|N03AB05|
clonazepam|N03AE01|
carbamazepine|N03AF01|
oxcarbazepine|N03AF02|
valproic acid|N03AG01|sodium valproate;valproate;valproate sodium;divalproex;divalproex sodium
lamotrigine|N03AX09|
topiramate|N03AX11|
levetiracetam|N03AX14|
lacosamide|N03AX18|
brivaracetam|N03AX23|
chlorpromazine|N05AA01|
prochlorperazine|N05AB04|
trifluoperazine|N05AB06|
haloperidol|N05AD01|
clozapine|N05AH02|
olanzapine|N05AH03|
quetiapine|N05AH04|
amisulpride|N05AL05|
lithium|N05AN01|lithium carbonate
risperidone|N05AX08|
aripiprazole|N05AX12|
diazepam|N05BA01|
chlordiazepoxide|N05BA02|
lorazepam|N05BA06|
clobazam|N05BA09|
alprazolam|N05BA12|
etizolam|N05BA19|
nitrazepam|N05CD02|
midazolam|N05CD08|
zolpidem|N05CF02|
melatonin|N05CH01|
buspirone|N05BE01|
imipramine|N06AA02|
clomipramine|N06AA04|
amitriptyline|N06AA09|amitryptyline
nortriptyline|N06AA10|
doxepin|N06AA12|
dosulepin|N06AA16|dothiepin
fluoxetine|N06AB03|
citalopram|N06AB04|
paroxetine|N06AB05|
sertraline|N06AB06|
fluvoxamine|N06AB08|
escitalopram|N06AB10|
trazodone|N06AX05|
mirtazapine|N06AX11|
bupropion|N06AX12|
venlafaxine|N06AX16|
duloxetine|N06AX21|
desvenlafaxine|N06AX23|
methylphenidate|N06BA04|
atomoxetine|N06BA09|
piracetam|N06BX03|
citicoline|N06BX06|
donepezil|N06DA02|
rivastigmine|N06DA03|
memantine|N06DX01|
flavoxate|G04BD02|
oxybutynin|G04BD04|
tolterodine|G04BD07|
solifenacin|G04BD08|
darifenacin|G04BD10|
mirabegron|G04BD12|
sildenafil|G04BE03|
tadalafil|G04BE08|
phenazopyridine|G04BX06|
dapoxetine|G04BX14|
alfuzosin|G04CA01|
tamsulosin|G04CA02|
silodosin|G04CA04|
finasteride|G04CB01|
dutasteride|G04CB02|
ethinylestradiol|G03CA01|ethinyl estradiol;ethinyloestradiol
estradiol|G03CA03|oestradiol
levonorgestrel|G03AC03,G03AD01|
desogestrel|G03AC09|
drospirenone|G03AC10|
medroxyprogesterone|G03DA02,G03AC06|
progesterone|G03DA04|
dydrogesterone|G03DB01|
norethisterone|G03DC02,G03AC01|norethindrone
clomifene|G03GB02|clomiphene
mifepristone|G03XB01|
azathioprine|L04AX01|
methotrexate|L04AX03|
leflunomide|L04AK01|
ciclosporin|L04AD01|cyclosporine;cyclosporin
tacrolimus|L04AD02|
mycophenolic acid|L04AA06|mycophenolate;mycophenolate mofetil
tofacitinib|L04AF01|
ketamine|N01AX03|
etomidate|N01AX07|
propofol|N01AX10|
thiopental|N01AF03,N05CA19|thiopentone
procaine|N01BA02|
tetracaine|N01BA03|amethocaine
benzocaine|N01BA05|
bupivacaine|N01BB01|
lidocaine|N01BB02,C01BB01|lignocaine
prilocaine|N01BB04|
articaine|N01BB08|
ropivacaine|N01BB09|
levobupivacaine|N01BB10|
suxamethonium|M03AB01|succinylcholine
vecuronium|M03AC03|
atracurium|M03AC04|
rocuronium|M03AC09|
cisatracurium|M03AC11|
ferrous fumarate|B03AA02|
ferrous sulfate|B03AA07|ferrous sulphate
ferrous ascorbate|B03AA10|
iron sucrose|B03AB02|saccharated iron oxide
cyanocobalamin|B03BA01|vitamin b12
hydroxocobalamin|B03BA03|
mecobalamin|B03BA05|methylcobalamin
folic acid|B03BB01|
erythropoietin|B03XA01|epoetin alfa
retinol|A11CA01|vitamin a
alfacalcidol|A11CC03|alphacalcidol
calcitriol|A11CC04|
colecalciferol|A11CC05|cholecalciferol;vitamin d3
thiamine|A11DA01|vitamin b1
ascorbic acid|A11GA01|vitamin c
nicotinamide|A11HA01|niacinamide
pyridoxine|A11HA02|vitamin b6
tocopherol|A11HA03|vitamin e
riboflavin|A11HA04|vitamin b2
biotin|A11HA05|
calcium gluconate|A12AA03|
potassium chloride|A12BA01|
potassium citrate|A12BA02|
sodium chloride|A12CA01|normal saline
zinc sulfate|A12CB01|zinc sulphate
magnesium sulfate|A12CC02,A06AD04|magnesium sulphate
chlorhexidine|S01AX09|
povidone iodine|S01AX18|
`;

export interface Ingredient { id: string; atc: string[]; aliases: string[] }
export const INGREDIENTS: Ingredient[] = INGREDIENTS_TEXT.trim().split("\n").map((l) => {
  const [id, atc, aliases] = l.split("|") as [string, string, string];
  return { id, atc: atc.split(",").filter(Boolean), aliases: [id.replace(/ \(.*\)$/, ""), ...aliases.split(";").filter(Boolean)].filter((a) => id !== "insulin (human)" || a !== "insulin") };
});

/** Fixed names that stand for more than one ingredient. */
export const COMBINATIONS: { alias: string; ingredients: string[] }[] = [
  ...["co amoxiclav", "coamoxiclav", "amoxiclav", "amoxyclav"].map((alias) => ({ alias, ingredients: ["amoxicillin", "clavulanic acid"] })),
  ...["co trimoxazole", "cotrimoxazole", "trimethoprim sulfamethoxazole", "trimethoprim sulphamethoxazole"].map((alias) => ({ alias, ingredients: ["sulfamethoxazole", "trimethoprim"] })),
];

export interface DrugClass {
  id: string;
  label: string;
  /** ATC prefixes that belong, and prefixes inside them that do not. */
  atc: string[];
  except?: string[];
  aliases: string[];
  /**
   * An allergy to one member stops every other member, as an allergy to the class does. Set for the two classes where the usual rule is to
   * avoid the class: penicillins and sulfonamide antibiotics (SPS below). In other classes a second member raises a "check" instead.
   */
  strict?: boolean;
}

export const CLASSES: DrugClass[] = [
  { id: "penicillins", label: "Penicillins", atc: ["J01C", "S01AA14", "S01AA19"], except: ["J01CG"], strict: true, aliases: ["penicillin", "penicillins", "pencillin", "penicilin"] },
  { id: "cephalosporins", label: "Cephalosporins", atc: ["J01DB", "J01DC", "J01DD", "J01DE", "J01DI02", "S01AA27"], aliases: ["cephalosporin", "cephalosporins", "cefalosporin", "cefalosporins"] },
  { id: "carbapenems", label: "Carbapenems", atc: ["J01DH"], aliases: ["carbapenem", "carbapenems"] },
  { id: "beta-lactams", label: "Beta-lactam antibiotics", atc: ["J01C", "J01D", "S01AA14", "S01AA19", "S01AA27"], except: ["J01CG"], aliases: ["beta lactam", "beta lactams", "betalactam", "betalactams"] },
  // Sulfasalazine is listed because it "contains the sulfonamide antibiotic sulfapyridine" (SPS below).
  { id: "sulfonamide-antibiotics", label: "Sulfa (sulfonamide) antibiotics", atc: ["J01EB", "J01EC", "J01ED", "D06BA", "S01AB", "A07AB", "A07EC01", "P01BF09"], strict: true, aliases: ["sulfa", "sulpha", "sulfas", "sulphas", "sulfonamide", "sulfonamides", "sulphonamide", "sulphonamides", "sulfa antibiotics"] },
  { id: "macrolides", label: "Macrolides", atc: ["J01FA", "S01AA17", "S01AA26"], aliases: ["macrolide", "macrolides"] },
  { id: "quinolones", label: "Quinolones", atc: ["J01M", "S01AE"], aliases: ["quinolone", "quinolones", "fluoroquinolone", "fluoroquinolones"] },
  { id: "tetracyclines", label: "Tetracyclines", atc: ["J01AA", "D06AA", "S01AA04", "S01AA09"], aliases: ["tetracycline", "tetracyclines"] },
  { id: "aminoglycosides", label: "Aminoglycosides", atc: ["J01G", "S01AA07"], aliases: ["aminoglycoside", "aminoglycosides"] },
  { id: "nitroimidazoles", label: "Nitroimidazoles", atc: ["J01XD", "P01AB"], aliases: ["nitroimidazole", "nitroimidazoles"] },
  { id: "azole-antifungals", label: "Azole antifungals", atc: ["J02AB", "J02AC", "D01AC"], aliases: ["azole", "azoles", "azole antifungal", "azole antifungals"] },
  { id: "nsaids", label: "NSAIDs (anti-inflammatory painkillers), aspirin included", atc: ["M01AA", "M01AB", "M01AC", "M01AE", "M01AG", "M01AH", "M01AX01", "M01AX17", "M02AA", "S01BC", "N02BA", "B01AC06"], except: ["S01BC08"], aliases: ["nsaid", "nsaids", "non steroidal anti inflammatory drug", "non steroidal anti inflammatory drugs", "nonsteroidal anti inflammatory drugs", "anti inflammatory drugs"] },
  { id: "salicylates", label: "Salicylates", atc: ["N02BA", "B01AC06", "S01BC08", "D01AE12"], aliases: ["salicylate", "salicylates"] },
  { id: "pyrazolones", label: "Pyrazolones", atc: ["N02BB", "M01AA"], aliases: ["pyrazolone", "pyrazolones"] },
  { id: "opioids", label: "Opioids", atc: ["N02A", "R05DA04", "N01AH"], aliases: ["opioid", "opioids", "opiate", "opiates"] },
  { id: "ace-inhibitors", label: "ACE inhibitors", atc: ["C09AA"], aliases: ["ace inhibitor", "ace inhibitors", "acei"] },
  { id: "arbs", label: "Angiotensin receptor blockers", atc: ["C09CA"], aliases: ["arb", "arbs", "angiotensin receptor blocker", "angiotensin receptor blockers"] },
  { id: "statins", label: "Statins", atc: ["C10AA"], aliases: ["statin", "statins"] },
  { id: "ppis", label: "Proton pump inhibitors", atc: ["A02BC"], aliases: ["ppi", "ppis", "proton pump inhibitor", "proton pump inhibitors"] },
  { id: "benzodiazepines", label: "Benzodiazepines", atc: ["N05BA", "N05CD", "N03AE"], aliases: ["benzodiazepine", "benzodiazepines"] },
  { id: "local-anaesthetics", label: "Local anaesthetics", atc: ["N01B", "C01BB01"], except: ["N01BX06"], aliases: ["local anaesthetic", "local anaesthetics", "local anesthetic", "local anesthetics", "local anaesthesia", "local anesthesia"] },
];

/** Where each "related class" statement comes from. */
export const SOURCES = {
  drugAllergy2022: "Khan DA et al. Drug allergy: a 2022 practice parameter update. J Allergy Clin Immunol 2022. doi:10.1016/j.jaci.2022.08.028",
  nsaid2019: "Blanca-Lopez N et al. NSAID-induced reactions: classification, prevalence, impact, and management strategies. J Asthma Allergy 2019;12:217-233. doi:10.2147/JAA.S164806",
  spsSulfonamide2026: "NHS Specialist Pharmacy Service. Choosing medicines in sulfonamide hypersensitivity. Updated 9 Sep 2026. sps.nhs.uk",
} as const;

export interface Relation {
  /** What the allergy is to, and what is being prescribed. A class id, or an ingredient id written "=name". */
  from: string[];
  to: string[];
  level: "CHECK" | "INFO";
  advice: string;
  source: string;
}

/**
 * Relations between classes that may or may not matter for this patient. They never stop a prescription by themselves.
 * Deliberately absent: sulfonamide antibiotics to furosemide, thiazides, sulfonylureas or celecoxib, because cross-reactivity there "is not
 * expected" (SPS), and paracetamol after an NSAID reaction, which is "generally well tolerated" (Blanca-Lopez).
 */
export const RELATIONS: Relation[] = [
  { from: ["penicillins"], to: ["cephalosporins"], level: "CHECK", source: SOURCES.drugAllergy2022, advice: "Penicillins and cephalosporins can cross-react, mostly when their side chains are alike. The guideline allows any cephalosporin after a reaction that was not anaphylaxis, and one with a different side chain after anaphylaxis. Ask what the reaction was." },
  { from: ["cephalosporins"], to: ["penicillins"], level: "CHECK", source: SOURCES.drugAllergy2022, advice: "The guideline allows a penicillin after a cephalosporin reaction that was not anaphylaxis, and suggests testing first after anaphylaxis. Ask what the reaction was." },
  { from: ["penicillins", "cephalosporins"], to: ["carbapenems"], level: "INFO", source: SOURCES.drugAllergy2022, advice: "Same wider family. The guideline allows a carbapenem without testing or extra precautions." },
  { from: ["penicillins", "cephalosporins"], to: ["=aztreonam"], level: "INFO", source: SOURCES.drugAllergy2022, advice: "Same wider family. The guideline allows aztreonam without testing, except after a ceftazidime reaction." },
  { from: ["=ceftazidime"], to: ["=aztreonam"], level: "CHECK", source: SOURCES.drugAllergy2022, advice: "Ceftazidime and aztreonam share an identical side chain." },
  { from: ["=aztreonam"], to: ["=ceftazidime"], level: "CHECK", source: SOURCES.drugAllergy2022, advice: "Ceftazidime and aztreonam share an identical side chain." },
  { from: ["nsaids"], to: ["pyrazolones"], level: "CHECK", source: SOURCES.nsaid2019, advice: "Pyrazolones are anti-inflammatory painkillers too. Some patients react to several unrelated ones. Ask which medicines caused a reaction." },
  { from: ["sulfonamide-antibiotics"], to: ["=dapsone"], level: "CHECK", source: SOURCES.spsSulfonamide2026, advice: "Up to 20% of people sensitive to sulfonamide antibiotics also react to dapsone. Avoid it if the reaction was serious." },
];

/** Two beta-lactams with no more specific statement above (faropenem after a penicillin reaction, for example). */
export const BETA_LACTAM_OTHER = { source: "WHO ATC groups J01C and J01D (beta-lactam antibacterials)", advice: "Both are beta-lactam antibiotics. No specific guidance is built in for this pair: decide from the reaction history." };

/** Selective COX-2 inhibitors: an NSAID, but the usual alternative after an NSAID reaction, so a "check" rather than a stop. */
export const COX2 = { atc: ["M01AH"], source: SOURCES.drugAllergy2022, advice: "A selective COX-2 inhibitor may be used as an alternative after an NSAID reaction. Confirm the reaction and that this choice is deliberate." };
/** Reacting to one NSAID often, but not always, means reacting to others. */
export const NSAID_CROSS = { source: SOURCES.drugAllergy2022, advice: "Some patients react to every COX-1 inhibitor (most NSAIDs and aspirin), others to a single one. Ask which medicines have been taken safely since." };

/** Allergies that are not to a medicine. The checker compares active ingredients only, so it says so instead of asking for an acknowledgement each time. */
export const NON_DRUG = ["dust", "dust mite", "dust mites", "pollen", "peanut", "peanuts", "nut", "nuts", "milk", "egg", "eggs", "fish", "shellfish", "prawn", "prawns", "seafood", "wheat", "gluten", "soy", "soya", "latex", "animal dander", "cat", "cats", "dog", "dogs", "bee sting", "insect sting", "insect bite", "mould", "mold"];
/** Words that mean "no allergies". They are not an allergy, and typing them is not the same as someone confirming it. */
export const NEGATIVE = ["no", "nil", "none", "na", "nka", "nkda", "no allergy", "no allergies", "no known allergy", "no known allergies", "no known drug allergy", "no known drug allergies", "not known", "unknown", "nothing", "no known", "no drug allergy", "no drug allergies"];
