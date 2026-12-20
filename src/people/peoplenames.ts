// Scottish-style given names by birth decade and sex (most popular first), and a weighted surname list.
// Plain data: ordinary names only, so any famous full name arises by chance.

export const FIRST_DECADE = 1920;
export const DECADES = 11; // 1920s .. 2020s

/** [female, male] name lists for each birth decade, 1920s first; earlier entries are more common. */
const BY_DECADE: readonly [string, string][] = [
  // 1920s
  ['Margaret Mary Agnes Jean Helen Isabella Catherine Elizabeth Janet Annie Jessie Christina Euphemia Williamina Grace Marion Ann Sarah Jane Georgina Robina Joan Alice Nellie Ellen Barbara Violet Dorothy Edith Wilhelmina Bridget Rose Flora Hannah Thomasina',
   'John James William Robert Thomas George Alexander David Andrew Peter Hugh Archibald Duncan Donald Charles Joseph Patrick Francis Henry Walter Samuel Matthew Edward Daniel Neil Malcolm Angus Adam Arthur Frederick Albert Gilbert Norman Allan Michael'],
  // 1930s
  ['Margaret Mary Jean Helen Agnes Catherine Elizabeth Isabella Janet Jessie Anne Irene Sheila Moira Marion Christina Grace Joan Betty Jane Ann Annie Isobel Nancy Ellen Doris Rose Marjorie Evelyn Euphemia Alice Joyce Muriel Ina Rena',
   'John James William Robert Thomas George David Alexander Andrew Peter Hugh Ian Duncan Donald Charles Joseph Patrick Francis Archibald Kenneth Edward Henry Walter Alan Gordon Norman Neil Malcolm Ronald Douglas Samuel Michael Daniel Matthew Angus'],
  // 1940s
  ['Margaret Mary Elizabeth Jean Catherine Helen Anne Agnes Isabel Janet Sheila Moira Irene Patricia Christine Marion Ann Isobel Elaine Jessie Joan Doreen Maureen Evelyn Rosemary Brenda Frances Kathleen Sandra Grace Rena Eileen Ruth Hazel Norma',
   'John James William Robert David Thomas George Alexander Andrew Ian Peter Hugh Alan Kenneth Gordon Douglas Ronald Charles Michael Brian Francis Joseph Patrick Edward Neil Donald Malcolm Norman Graham Stewart Derek Iain Duncan Bernard Colin'],
  // 1950s
  ['Margaret Elizabeth Catherine Mary Anne Susan Linda Janet Helen Patricia Sandra Christine Moira Isobel Jean Ann Carol Irene Elaine Kathleen Maureen Marion Morag Fiona Pauline Rosemary Lorna Wendy Valerie Dorothy Frances Shona Jacqueline Evelyn Gail',
   'John James William Robert David Thomas Alan Ian George Alexander Andrew Peter Stuart Kenneth Brian Gordon Douglas Michael Charles Graham Neil Colin Iain Joseph Francis Patrick Edward Hugh Donald Ronald Malcolm Derek Richard Robin Gerard'],
  // 1960s
  ['Susan Elizabeth Margaret Catherine Karen Linda Lorraine Alison Fiona Anne Gillian Mary Sharon Jacqueline Julie Lesley Shona Pauline Angela Elaine Morag Carol Jennifer Joanne Tracy Yvonne Diane Lynn Heather Kim Jane Ann Valerie Deborah Wendy',
   'David John James William Robert Alan Stuart Gordon Andrew Ian Thomas Kevin Paul Brian Graham Colin Iain Mark Steven Stephen Michael Derek Kenneth Douglas Neil George Peter Alexander Martin Richard Gary Duncan Raymond Christopher Hugh'],
  // 1970s
  ['Karen Lorraine Gillian Elaine Fiona Susan Lisa Donna Alison Claire Nicola Julie Louise Michelle Angela Lynn Tracy Joanne Mandy Lesley Shona Pamela Kirsteen Catherine Jacqueline Victoria Sarah Laura Emma Amanda Debbie Yvonne Caroline Ann Elizabeth',
   'David Stephen Paul Kevin John Steven Mark Gary Scott Andrew Craig Alan Colin Brian James Robert Michael William Grant Graeme Iain Stuart Derek Martin Neil Richard Thomas Christopher Darren Gordon Barry Ian Allan Alistair Euan'],
  // 1980s
  ['Laura Gemma Lauren Louise Kirsty Claire Lisa Nicola Stacey Kelly Emma Jennifer Sarah Michelle Lindsay Amanda Donna Natalie Leanne Kerry Lynsey Victoria Joanne Rachel Pamela Catherine Hayley Elaine Fiona Ashley Danielle Jillian Karen Debbie Stephanie',
   'Scott Craig Steven Kevin Stephen Gary Paul David Andrew Ross Barry Mark Jamie Darren Christopher Michael John James Ryan Grant Martin Graeme Stuart Allan Neil Robert Thomas Colin Euan Kenneth Daniel Richard Iain Lee William'],
  // 1990s
  ['Lauren Rebecca Emma Jennifer Gemma Nicole Laura Kirsty Hayley Chloe Amy Sarah Danielle Stephanie Rachel Jade Megan Natalie Shannon Kayleigh Leanne Victoria Ashley Lisa Hannah Jodie Caitlin Robyn Fiona Nicola Zoe Abbie Louise Kimberley Sophie',
   'Ryan Craig Scott Kyle Jamie Andrew Steven Ross Callum Michael Liam Daniel Connor Mark Christopher David Sean Kevin Lewis Stuart Martin John Darren Grant Calum Thomas Gary Stephen Matthew Euan Robert James Dean Fraser Jordan'],
  // 2000s
  ['Emma Chloe Amy Sophie Megan Lauren Rebecca Ellie Erin Hannah Kayleigh Jessica Rachel Holly Caitlin Katie Rachael Abbie Shannon Nicole Eilidh Leah Olivia Kirsty Courtney Lucy Jodie Morgan Emily Niamh Rhiannon Jade Ashleigh Lisa Danielle',
   'Ryan Jack Callum Kyle Lewis Liam Connor Jamie Daniel Aidan Cameron Dylan Euan Ross Matthew Andrew Adam Kieran Sean Scott Nathan Jordan Michael Fraser Craig Ben Robbie Calum Thomas Reece Ewan Blair Alexander Josh Christopher'],
  // 2010s
  ['Sophie Emily Olivia Ava Isla Lucy Amelia Ellie Grace Ruby Eilidh Freya Mia Chloe Jessica Emma Erin Millie Lily Hannah Holly Katie Sophia Brooke Evie Charlotte Zara Skye Abigail Ella Rebecca Amy Layla Niamh Orla',
   'Jack Lewis Callum Cameron Rory Alexander Finlay Oliver Logan Harris Jamie Noah Ryan Archie Lucas Jacob Ethan Daniel Max Aaron Kyle Thomas Leo Adam Matthew Liam Charlie Harry Brodie Alfie Connor Dylan Ruaridh Kai Owen'],
  // 2020s
  ['Olivia Isla Amelia Ava Willow Freya Aria Ivy Lily Emily Ella Rosie Sophie Orla Grace Millie Mia Evie Harper Hallie Ruby Charlotte Sophia Esme Thea Luna Maisie Eilidh Isabella Daisy Iona Skye Poppy Zoe Robyn',
   'Noah Oliver Jack Leo Arthur Finley Theo Lewis Charlie Rory Archie Alfie Harris Freddie Luca Jaxon Max Oscar Lucas Grayson Harry Ollie Brodie Hunter Reuben Teddy Thomas Jude Louie Callum Hudson Alexander Ruaridh Cameron Mason'],
];

const givenIndex = new Map<string, number>();
export const GIVEN_NAMES: string[] = [];
function idx(n: string): number {
  let i = givenIndex.get(n);
  if (i === undefined) { i = GIVEN_NAMES.length; GIVEN_NAMES.push(n); givenIndex.set(n, i); }
  return i;
}

/** Name ids per decade and sex (0 female, 1 male): GIVEN_BY_DECADE[decade][sex]. */
export const GIVEN_BY_DECADE: number[][][] = BY_DECADE.map(([f, m]) => [f.split(' ').map(idx), m.split(' ').map(idx)]);
/** Cumulative pick weights per name list: the name at rank r weighs 1 / (r + 5), so the top name is about a tenth of its cohort. */
export const GIVEN_CUM: Float64Array[][] = GIVEN_BY_DECADE.map((sx) => sx.map((list) => {
  const c = new Float64Array(list.length);
  let t = 0;
  for (let r = 0; r < list.length; r++) { t += 1 / (r + 5); c[r] = t; }
  return c;
}));

/** Birth decade index (0 = 1920s) for a person of this age in the city's present year. */
export function decadeOf(age: number): number {
  const d = Math.floor((2025 - age - FIRST_DECADE) / 10);
  return d < 0 ? 0 : d >= DECADES ? DECADES - 1 : d;
}

// Surnames, roughly from most to least common. Weight of rank r is 1000 / (r + 20).
const SURNAME_TEXT = `
Smith Brown Wilson Campbell Stewart Thomson Robertson Anderson Macdonald Scott Reid Murray Taylor Clark Ross Young
Mitchell Watson Morrison Paterson Fraser Graham Hamilton Gray Kerr Cameron Martin Henderson Johnston Duncan Miller
Davidson Ferguson Simpson Allan Bell Mackay Grant Docherty McLean Kelly Mackenzie Walker Black Boyle Murphy McGregor
Russell Walsh Munro Hughes Gibson Macleod Marshall Burns Craig Hunter Wallace Cunningham Sinclair Gordon Dickson Muir
White Jamieson Findlay Moore Forbes Kennedy Bruce Lindsay Wright Wood Stevenson Sutherland Nicol Mason Rennie Aitken
Hay Millar Alexander Mathieson Christie Little Logan Smart Mair Gallagher McCallum McKay Rae Moffat Barr Arnott
Ramsay Rankin Fleming Napier Park Houston Lennox Maxwell Buchanan Kirk Pollock Neilson Ritchie Lang Dunn Welsh Hogg
Hendry Cairns Lowrie Gilmour Fyfe Lamont McMillan McNeil McKenzie Blair Cooper Jackson Law Livingstone Borland Ogilvie
Rodger Weir Burnett Tait Dow Irvine Crawford Shaw Somerville Telfer Wylie Yule Inglis Keith Kidd Laing Leitch Lyon
MacKinnon Malcolm Mann Marr McArthur McBride McCabe McClure McCulloch McDougall McEwan McFarlane McGill McIntosh McIntyre
McKechnie McKinlay McLaren McLellan McLeish McNab McPhail McPherson McQueen McRae McSween Melville Menzies Michie Moir
Mullen Napier Nelson Orr Pattison Pirie Prentice Purdie Reilly Riddell Rintoul Roberts Robb Rose Rutherford Shand
Sloan Spence Steel Strachan Swan Tennant Thorburn Todd Turnbull Urquhart Vass Wade Walls Wardlaw Waugh Weddell Wells
Whyte Williamson Wilkie Winton Wishart Wotherspoon Younger Adam Adamson Aird Anderton Armstrong Auld Baillie Bain
Baird Balfour Barclay Bell Beattie Binnie Bissett Blackie Boag Bowman Boyd Brand Brodie Brownlie Bryce Buist Burgess
Burke Byers Cairney Calder Callaghan Cameron Carmichael Carr Carruthers Cassidy Chalmers Chisholm Clelland Cochrane
Colquhoun Connell Connolly Conway Cook Cormack Cowan Cowie Craik Cranston Crichton Crombie Cruickshank Cumming Currie
Dalgleish Dalziel Darroch Davie Dawson Deans Dempster Devlin Dewar Dick Dobbie Doig Donaldson Donnelly Douglas Doyle
Drummond Dunbar Dunlop Dyer Easton Edgar Elder Elliot Ewing Fairbairn Fairlie Farquhar Feeney Fenton Ferrier Finnie
Fisher Fitzpatrick Flanagan Forrest Foster Fowler Fulton Galbraith Gall Galloway Gardner Garvie Geddes Gemmell Gentle
Gillespie Gilchrist Glass Glen Gold Goodall Gourlay Gow Gracie Greig Gunn Guthrie Haddow Haig Haldane Hall Halliday
Hannah Hardie Harkness Harper Harvey Hastie Hawthorn Heggie Hepburn Herd Hill Hogarth Holmes Horne Howie Hume Hutchison
Imrie Ingram Innes Izatt Jack Jardine Jeffrey Johnstone Kane Keenan Kemp Kerr Kinnear Knox Laidlaw Lambie Lauder Lawson
Leask Leckie Lees Leishman Lennie Leslie Lewis Linton Lockhart Lorimer Lothian Love Lumsden Lynch Macaulay MacBeth
MacColl MacGillivray MacInnes MacIver MacKay Maclean MacNeill MacPhee Main Mair Manson Martin Masterton Mather
McAdam McAllister McAlpine McAulay McAvoy McBain McCaig McCall McClelland McColl McCormack McCrae McCrone McDade McEachern
McElroy McFadyen McGeachy McGhee McGowan McGuire McHardy McHugh McInally McKeown McKerrow McLachlan McLennan McMahon
McManus McMenemy McMurray McNair McNaught McNicol McPake McTaggart McVey McWilliam Meek Mellis Methven Middleton Milne
Minto Moncrieff Montgomery Moodie Morgan Morton Mowat Mudie Muirhead Mulholland Mungall Mulvey Nairn Neil Nesbitt Newlands
Nimmo Niven Noble Norris Oliver O'Neill Paton Pearson Peden Pender Penman Petrie Philip Pickering Playfair Porter
Pratt Provan Pryde Quinn Rafferty Raeburn Rattray Redpath Reekie Renwick Rhind Richmond Rigg Robson Rogers Rollo
Rowan Roy Ruddock Rushton Salmond Sandilands Sandison Scobie Seaton Semple Sharp Shearer Shields Sibbald Sim Skinner
Slater Small Smellie Spiers Sproul Stark Steele Stephen Stirling Stobo Stoddart Storrie Stuart Sturrock Swinton Syme
Tennent Thain Thompson Tierney Torrance Tough Traynor Trotter Tulloch Turner Tweedie Urie Valentine Walkinshaw
Wardrop Watt Waddell Webster Wemyss Wham Wilkinson Wilson Winter Wyllie Yellowlees Yorston Anstruther Arbuckle Auchinleck
Bannerman Bathgate Beveridge Birrell Bonnar Borthwick Bremner Brechin Broadfoot Bunyan Caird Cathcart Clydesdale Coats
Comrie Corbett Cosgrove Coulter Cuthbertson Dalrymple Denholm Dinwoodie Dorward Drysdale Dudgeon Eadie Eckford
Falconer Faulds Fergusson Fotheringham Gilfillan Gillies Glendinning Hair Hendrie Hislop Hodge Holland Hood Kilpatrick
Kinghorn Lawrie Learmonth Lochhead Lyall Mackie Meikle Murdoch Pettigrew Rodgers Sempill Tannahill Weatherstone
`;

/** Distinct surnames in rank order. */
export const SURNAMES_P: string[] = [...new Set(SURNAME_TEXT.split(/\s+/).filter((s) => s.length > 0))];
/** Cumulative weights over SURNAMES_P. */
export const SURNAME_CUM: Float64Array = (() => {
  const c = new Float64Array(SURNAMES_P.length);
  let t = 0;
  for (let r = 0; r < c.length; r++) { t += 1000 / (r + 20); c[r] = t; }
  return c;
})();

/** First index whose cumulative weight exceeds u * total (u in [0, 1)). */
export function pickCum(cum: Float64Array, u: number): number {
  const target = u * cum[cum.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] > target) hi = m; else lo = m + 1; }
  return lo;
}
