/** Word lists for the name generators (data only). */

/** Real Glasgow street / district names that generated names must never use (compared per word, lower case). */
export const REAL_GLASGOW: readonly string[] = [
  'sauchiehall', 'buchanan', 'argyle', 'byres', 'hope', 'gordon', 'bath', 'renfield', 'duke', 'dumbarton',
  'paisley', 'clarkston', 'great', 'western', 'maryhill', 'gallowgate', 'trongate', 'dalmarnock', 'pollokshaws',
  'hillhead', 'partick', 'govan', 'gorbals', 'anniesland', 'possilpark', 'springburn', 'shettleston', 'parkhead',
  'bridgeton', 'cathcart', 'langside', 'shawlands', 'pollokshields', 'kelvinside', 'dennistoun', 'cambuslang',
  'rutherglen', 'queen', 'union', 'hanover', 'wellington', 'nelson', 'cowcaddens', 'candleriggs', 'saltmarket',
  'ingram', 'jamaica', 'cadogan', 'elmbank', 'garscube', 'blythswood', 'bothwell', 'broomielaw', 'glassford',
  'miller', 'virginia', 'kelvin', 'clyde', 'dalmuir', 'knightswood', 'drumchapel', 'easterhouse', 'castlemilk',
  'toryglen', 'carntyne', 'tollcross', 'hamilton', 'kingston', 'woodlands', 'cranstonhill', 'finnieston',
];

export const DISTRICT_PREFIX: readonly string[] = [
  'Bal', 'Kil', 'Auch', 'Dal', 'Kin', 'Craig', 'Glen', 'Strath', 'Inver', 'Car', 'Ard', 'Ruther', 'Dun', 'Ban',
  'Dre', 'Mon', 'Tor', 'Cul', 'Pit', 'Loch', 'Drum', 'Bard', 'Gart', 'Mearn', 'Coll', 'Fin', 'Lang', 'Aber',
  'Bran', 'Cairn', 'Cast', 'Clach', 'Cor', 'Dour', 'Ed', 'Fern', 'Gil', 'Hal', 'Kirk', 'Lan', 'Mill', 'Mor',
  'Newt', 'Rosk', 'Tulli', 'Wester', 'Easter',
];
export const DISTRICT_SUFFIX: readonly string[] = [
  'ton', 'side', 'hill', 'bank', 'haugh', 'muir', 'burn', 'field', 'shaw', 'lea', 'park', 'wood', 'brae', 'hall',
  'ford', 'dale', 'holm', 'ness', 'rig', 'law', 'cross', 'mains', 'well', 'bridge', 'head', 'mill', 'gate', 'moss',
  'loan', 'ley', 'don', 'croft',
];
export const DISTRICT_WORDS: readonly string[] = [
  'Port', 'Mill', 'Kirk', 'Cross', 'Wynd', 'Cairn', 'Haugh', 'Holm', 'Linn', 'Brae', 'Moss', 'Loanhead',
  'Muirhead', 'Newbigging', 'Craigend', 'Ferrytoll', 'Wellgate', 'Seton', 'Eastfield', 'Greenlaw', 'Hillfoot',
  'Kirkton', 'Bridgend', 'Burnhead', 'Netherton', 'Overton', 'Southbank', 'Westerlea', 'Woodend', 'Milnbank',
];
/** What tells stations of one district apart where no point of the compass does. */
export const STATION_WORDS: readonly string[] = ['Parkway', 'Green', 'Halt', 'Park', 'Moor', 'Grange', 'Meadow', 'Cottages'];
export const QUALIFIERS: readonly string[] = ['North', 'South', 'East', 'West', 'Upper', 'Lower', 'New', 'Old'];

const SURNAME_WORDS = `Allan Anderson Baird Barclay Bain Beaton Black Blair Boyd Brodie Bruce Cameron Campbell Carmichael
Carnegie Chalmers Colquhoun Cowan Crawford Cumming Dewar Donaldson Douglas Drummond Duncan Dunlop Elliot Erskine
Ferguson Forbes Forsyth Fraser Galbraith Gibb Gilmour Graham Grant Gray Gunn Haig Henderson Hunter Imrie Innes
Irvine Jardine Keith Kerr Kinnear Laidlaw Lamont Lauder Leitch Lennox Leslie Lindsay Logan Lyon MacAlpine
MacDonald Mackay Mackenzie MacLean MacLeod Maxwell McBride McCall McKinnon Melville Menzies Moncrieff
Montgomery Morrison Muir Munro Murray Napier Neilson Nicol Ogilvie Paterson Rankin Reid Ritchie Robertson Rollo
Ross Rutherford Scott Shaw Sinclair Skene Spence Stewart Stirling Sutherland Swinton Tait Thomson Urquhart
Wallace Watson Wemyss Whyte Wilson Wishart Wylie Young Aitken Auld Balfour Cochrane Dalziel Fleming Gillespie
Hay Kennedy Livingstone Lockhart Mitchell Orr Primrose Pringle Sandeman Tennant Wardlaw`;

const NATURE = `Alder Ash Aspen Beech Birch Bramble Broom Bracken Cedar Chestnut Clover Elder Elm Fern Fir Gorse
Hawthorn Hazel Heather Holly Hornbeam Juniper Larch Laurel Lime Linden Maple Oak Orchard Pine Poplar Primrose
Rowan Sycamore Thistle Thorn Willow Yew Bluebell Foxglove Harebell Honeysuckle Meadow Moss Heron Curlew
Lapwing Osprey Kestrel Swallow Plover Wren Falcon Otter Badger Stag Roe Hare Skylark Rookery Daisy Violet
Bluebird Greenfield Sparrow Linnet Goldfinch Merlin Eider Swan`;

const PLACEY = `Abbey Bridgend Burnside Cairn Castle Chapel Croft Dene Dovecot Ferry Fountain Glebe Granary Haven
Hillfoot Holm Howe Kilns Knowe Linn Loan Mains Manse Market Moor Newhall Pend Quarry Rigg Rood Sandy Shore Smithy
Spital Steading Tannery Toll Tower Vennel Wellhead Windmill Woodend Brewery Foundry Distillery Ropeworks Maltings
Craigend Hillend Kirkgate Burnbank Meadowbank Crosshill Millbrae Braehead Southfield Northfield Westfield
Eastfield Highfield Lowfield Springfield Fairfield Longmuir Redmoss Whinhill Blackhill Greenbank Stonebank
Gladstone Ashgrove Elmpark Oakbank Thornhill Rosebank Woodside Linkfield Craighall Kingsmuir Muirend`;

const HISTORY = `Abbotsford Bannockburn Covenant Drover Fisher Forester Jacobite Mason Merchant Piper Pilgrim Chancellor
Provost Bailie Laird Thane Templar Cooper Weaver Shepherd Skinner Tanner Baxter Fletcher Walker Wright Glover
Mercat Mercer Saddler Chandler Cordiner Brewster Lorimer Waulker Flaxmill Covenanters
Chieftain Highland Lowland Borders Lothian Galloway Moray Atholl Breadalbane Cromarty
Caledonian Pictish Roman Antonine Bannock Wallace-Green Thistlebank Saltire Tartan Claymore`;

const split = (s: string): string[] => s.split(/\s+/).filter((w) => w.length > 0 && !w.includes('-'));

/** Hand-written street stems (surnames, nature, place-like words, history), real Glasgow names removed. */
export const STEM_POOL: readonly string[] = (() => {
  const bad = new Set(REAL_GLASGOW);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of [...split(SURNAME_WORDS), ...split(NATURE), ...split(PLACEY), ...split(HISTORY)]) {
    if (bad.has(w.toLowerCase()) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
})();

const notReal = (w: string): boolean => !w.toLowerCase().split(/\s+/).some((x) => REAL_GLASGOW.includes(x));

/** Common Scottish surnames (building and college names), real Glasgow names removed; Anderson and Boyd are left out
 * (founders' names of real Glasgow institutions). */
export const SURNAMES: readonly string[] = [
  'Allan', 'Baird', 'Barclay', 'Black', 'Blair', 'Brodie', 'Bruce', 'Cameron', 'Campbell',
  'Chalmers', 'Cowan', 'Crawford', 'Cumming', 'Dewar', 'Donaldson', 'Douglas', 'Drummond', 'Duncan', 'Dunlop',
  'Erskine', 'Ferguson', 'Forbes', 'Fraser', 'Gilmour', 'Graham', 'Grant', 'Gray', 'Henderson', 'Hunter', 'Innes',
  'Kerr', 'Lamont', 'Lindsay', 'Mackay', 'Mackenzie', 'MacLean', 'MacLeod', 'Maxwell', 'Melville', 'Menzies',
  'Morrison', 'Muir', 'Munro', 'Murray', 'Napier', 'Ogilvie', 'Paterson', 'Rankin', 'Reid', 'Ritchie', 'Robertson',
  'Ross', 'Scott', 'Sinclair', 'Stewart', 'Sutherland', 'Thomson', 'Wallace', 'Watson', 'Young', 'Laidlaw',
  'Rutherford',
].filter(notReal);

/** University subjects, plain English (department and building names), real Glasgow names removed. */
export const SUBJECTS: readonly string[] = [
  'Chemistry', 'Physics', 'Mathematics', 'Statistics', 'Computing Science', 'Law', 'History', 'Engineering',
  'Civil Engineering', 'Mechanical Engineering', 'Electrical Engineering', 'Chemical Engineering', 'Medicine',
  'Nursing', 'Pharmacy', 'Dentistry', 'Veterinary Medicine', 'Biology', 'Biochemistry', 'Geology', 'Geography',
  'Psychology', 'Philosophy', 'Economics', 'Accounting', 'Business', 'Politics', 'Sociology', 'Education',
  'English', 'Scottish Literature', 'Celtic', 'Classics', 'Modern Languages', 'Music', 'Theology', 'Architecture',
  'Naval Architecture', 'Astronomy', 'Agriculture', 'Archaeology', 'Anatomy',
].filter(notReal);
