/**
 * Passwords that turn up again and again in published lists of leaked passwords, lower case, eight characters or longer
 * (anything shorter is refused for its length). A guesser tries these first, so nobody may choose one. Add to the list freely.
 */
const LIST = `
password password1 password12 password123 password1234 password12345 password123456 password01 password11 password99 password2 password21
password22 password23 password69 password7 password! password1! password@1 password@12 password@123 password@1234 password#1 passw0rd
passw0rd1 passw0rd123 p@ssword p@ssword1 p@ssword123 p@ssw0rd p@ssw0rd1 p@ssw0rd12 p@ssw0rd123 pa55word mypassword newpassword passwords
passpass pass1234 pass12345 pass@123 pass@1234 pass@12345
12345678 123456789 1234567890 12345678910 123456789a 1234567891 12344321 12341234 1234qwer 1234abcd 123123123 123321123 123456123 123456987
1234554321 12345qwert 123qweasd 123qwe123 11112222 11223344 1122334455 0123456789 01234567 87654321 987654321 9876543210 0987654321
147258369 147852369 159753456 789456123 741852963 963852741 1q2w3e4r 1q2w3e4r5t 1q2w3e4r5t6y 1qaz2wsx 1qaz2wsx3edc 1qazxsw2 zaq12wsx
zaq1zaq1 q1w2e3r4 q1w2e3r4t5 a1b2c3d4 a1b2c3d4e5 abcd1234 abcd@1234 abc12345 abc123456 abc@1234 abc@12345 abcdefgh abcdefghi abcdefg1
abcdef123 asdfasdf asdfghjk asdfghjkl asdf1234 qwertyui qwertyuiop qwerty12 qwerty123 qwerty1234 qwerty12345 qwerty123456 qwerty@123
qwerqwer qwer1234 qazwsxedc zxcvbnm1 zxcvbnm123 zxcvzxcv
admin123 admin1234 admin12345 admin@123 admin@1234 admin@12345 administrator adminadmin admin123456 root1234 toor1234 changeme changeme1
changeme123 change@123 default1 default123 letmein1 letmein123 welcome1 welcome12 welcome123 welcome1234 welcome@1 welcome@123 welcome@1234
login123 guest123 guest1234 user1234 user@123 test1234 test12345 testtest testing1 testing123 temp1234 temp@123 master123 super123 superman
superman1 supervisor support1 support123 secret12 secret1234 internet computer computer1 iloveyou iloveyou1 iloveyou2 iloveyou123 ilovegod
ilovemom iloveindia loveyou1 lovelove sunshine sunshine1 princess princess1 princess123 football football1 baseball baseball1 basketball
cricket1 cricket123 cricketer sachin123 sachin10 dhoni007 virat123 kohli123 batman123 spiderman starwars starwars1 trustno1 whatever
whatever1 michelle jennifer jessica1 jordan23 michael1 charlie1 charlie123 monkey123 dragon123 shadow123 freedom1 liverpool liverpool1
chelsea1 arsenal1 manchester barcelona samsung1 samsung123 google123 facebook facebook1 gmail123 hello123 hello1234 hellohello goodluck
godisgreat jesus123 blessed1 family123 friends1 forever1 butterfly chocolate
india123 india1234 india@123 india@1234 bharat123 bharat@123 hindustan krishna1 krishna123 krishna@123 ganesh123 ganesh@123 ganesha1
saibaba1 saibaba123 sairam123 sairam@123 omsairam omsairam1 jaishreeram jaimatadi jaihind123 hanuman1 hanuman123 shivshiv shiva123 mahadev1
mahadev123 lakshmi1 lakshmi123 radhakrishna radheradhe bismillah bismillah1 786786786 mumbai123 delhi123 delhi@123 chennai123 bangalore
bangalore1 hyderabad hyderabad1 kolkata1 kolkata123 priya123 rahul123 rahul@123 rajesh123 suresh123 ramesh123 mahesh123 ganesh12 pooja123
deepak123 sandeep1 sandeep123 abhishek abhishek1 abhishek123
hospital hospital1 hospital123 hospital@1 hospital@123 hospital@1234 doctor123 doctor@123 nurse123 nurse@123 nursing123 pharmacy pharmacy1
pharmacy123 pharmacy@123 medical1 medical123 medicine medicine1 reception reception1 reception123 reception@123 clinic123 clinic@123 patient1
patient123 health123 apollo123 swasthya swasthya1 swasthya123 swasthya@123
`;
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set(LIST.split(/\s+/).filter(Boolean));
