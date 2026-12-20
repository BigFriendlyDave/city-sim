/** Trades and name words for business names (data only). Nothing here is a real firm or a real Glasgow name. */

/** A trade: its name, the nouns used in names ("Hazel News"), whether `Surname's` suits it, and its weights (base, hub, parade). */
export interface TradeDef { trade: string; words: readonly string[]; personal: boolean; w: readonly [number, number, number] }

const T = (trade: string, words: string[], personal: boolean, w: [number, number, number]): TradeDef => ({ trade, words, personal, w });

/** Shops: the base weight is for a shop on an ordinary street; hub and parade weights favour fashion and everyday trades. */
export const RETAIL: readonly TradeDef[] = [
  T('newsagent', ['News', 'Newsagents', 'Papers'], true, [10, 2, 18]),
  T('grocer', ['Grocers', 'Stores', 'Provisions'], true, [10, 3, 10]),
  T('butcher', ['Butchers', 'Meats'], true, [5, 1, 5]),
  T('baker', ['Bakery', 'Bakers', 'Baking'], true, [6, 2, 8]),
  T('chemist', ['Pharmacy', 'Chemists', 'Dispensary'], true, [5, 3, 6]),
  T('hairdresser', ['Hair', 'Cuts', 'Salon'], true, [8, 3, 14]),
  T('takeaway', ['Kitchen', 'Takeaway', 'Fry', 'Grill'], false, [8, 2, 16]),
  T('cafe', ['Cafe', 'Coffee House', 'Tearoom'], true, [6, 6, 6]),
  T('pub', ['Bar', 'Tavern', 'Inn', 'Arms'], false, [4, 4, 3]),
  T('off-licence', ['Wines', 'Drinks', 'Cellars'], true, [4, 1, 5]),
  T('florist', ['Flowers', 'Florists', 'Blooms'], true, [3, 3, 3]),
  T('bookmaker', ['Bookmakers', 'Betting'], true, [3, 1, 6]),
  T('hardware shop', ['Hardware', 'Tools', 'Ironmongers'], true, [3, 1, 2]),
  T('dry cleaner', ['Cleaners', 'Laundry', 'Valeting'], true, [2, 1, 3]),
  T('greengrocer', ['Greens', 'Fruit and Veg', 'Fresh Produce'], true, [3, 1, 3]),
  T('fishmonger', ['Fishmongers', 'Fish', 'Catch'], true, [2, 1, 2]),
  T('clothes shop', ['Fashions', 'Outfitters', 'Clothing'], true, [2, 10, 1]),
  T('shoe shop', ['Shoes', 'Footwear', 'Boots'], true, [1, 7, 1]),
  T('boutique', ['Boutique', 'Style', 'Atelier'], false, [1, 9, 1]),
  T('jeweller', ['Jewellers', 'Gems', 'Silversmiths'], true, [1, 6, 1]),
  T('department store', ['Emporium', 'Department Store', 'House'], true, [0, 5, 0]),
  T('bookshop', ['Books', 'Booksellers', 'Bookroom'], true, [1, 5, 1]),
  T('toy shop', ['Toys', 'Toy Box', 'Playthings'], true, [1, 3, 1]),
  T('electrical shop', ['Electrical', 'Electronics', 'Appliances'], true, [1, 5, 1]),
  T('opticians', ['Opticians', 'Eyecare', 'Vision'], true, [2, 3, 3]),
  T('furniture shop', ['Furnishings', 'Furniture', 'Interiors'], true, [1, 4, 1]),
];

export const OFFICES: readonly TradeDef[] = [
  T('solicitors', ['Law', 'Legal', 'Solicitors'], false, [10, 8, 0]),
  T('accountants', ['Accounting', 'Accountants', 'Audit'], false, [10, 8, 0]),
  T('architects', ['Architects', 'Design', 'Studio'], false, [5, 4, 0]),
  T('insurance brokers', ['Insurance', 'Assurance', 'Cover'], false, [6, 6, 0]),
  T('estate agents', ['Properties', 'Estates', 'Homes'], false, [6, 4, 0]),
  T('surveyors', ['Surveyors', 'Surveys', 'Valuers'], false, [3, 2, 0]),
  T('consulting engineers', ['Engineering', 'Consulting', 'Engineers'], false, [5, 3, 0]),
  T('advertising agency', ['Media', 'Marketing', 'Advertising'], false, [3, 5, 0]),
  T('recruitment agency', ['Recruitment', 'Staffing', 'Personnel'], false, [4, 4, 0]),
  T('software house', ['Software', 'Systems', 'Digital'], false, [4, 4, 0]),
  T('bank', ['Bank', 'Savings', 'Trust'], false, [2, 5, 0]),
  T('management consultants', ['Consultants', 'Advisory', 'Partners'], false, [5, 6, 0]),
  T('call centre', ['Contact', 'Connect', 'Services'], false, [4, 1, 0]),
  T('travel agents', ['Travel', 'Holidays', 'Journeys'], false, [2, 2, 0]),
];

export const INDUSTRIAL: readonly TradeDef[] = [
  T('engineering works', ['Engineering', 'Engineering Works', 'Machining'], false, [10, 0, 0]),
  T('foundry', ['Foundry', 'Castings', 'Ironworks'], false, [4, 0, 0]),
  T('joinery', ['Joinery', 'Woodworks', 'Timber'], false, [5, 0, 0]),
  T('printworks', ['Printers', 'Press', 'Printworks'], false, [5, 0, 0]),
  T('food factory', ['Foods', 'Food Works', 'Bakehouse'], false, [5, 0, 0]),
  T('brewery', ['Brewery', 'Brewing', 'Maltings'], false, [2, 0, 0]),
  T('chemical works', ['Chemicals', 'Chemical Works', 'Coatings'], false, [3, 0, 0]),
  T('textile mill', ['Mill', 'Textiles', 'Weaving'], false, [3, 0, 0]),
  T('plastics factory', ['Plastics', 'Mouldings', 'Polymers'], false, [3, 0, 0]),
  T('metalworks', ['Metalworks', 'Fabrication', 'Steel'], false, [6, 0, 0]),
  T('electronics factory', ['Electronics', 'Circuits', 'Components'], false, [3, 0, 0]),
  T('vehicle repairs', ['Motors', 'Garage', 'Autos'], false, [5, 0, 0]),
];

export const DISTRIBUTION: readonly TradeDef[] = [
  T('wholesaler', ['Wholesale', 'Supplies', 'Trading'], false, [8, 0, 0]),
  T('distribution centre', ['Distribution', 'Logistics', 'Freight'], false, [8, 0, 0]),
  T('haulage', ['Haulage', 'Transport', 'Carriers'], false, [5, 0, 0]),
  T('storage', ['Storage', 'Stores', 'Warehousing'], false, [4, 0, 0]),
  T('cash and carry', ['Cash and Carry', 'Trade Supplies', 'Bulk Foods'], false, [3, 0, 0]),
  T('parcel depot', ['Parcels', 'Couriers', 'Despatch'], false, [3, 0, 0]),
  T('builders merchant', ['Builders Supplies', 'Building Supplies', 'Merchants'], false, [4, 0, 0]),
];

export const RETAIL_TRADES: readonly string[] = RETAIL.map((t) => t.trade);
export const OFFICE_TRADES: readonly string[] = OFFICES.map((t) => t.trade);
export const INDUSTRIAL_TRADES: readonly string[] = INDUSTRIAL.map((t) => t.trade);
export const DISTRIBUTION_TRADES: readonly string[] = DISTRIBUTION.map((t) => t.trade);

/** Adjectives for "The Golden Fleece"-style names (no real Glasgow words). */
export const ADJECTIVES: readonly string[] = [
  'Golden', 'Silver', 'Royal', 'Crown', 'Corner', 'Little', 'Old', 'New', 'Bright', 'Fresh', 'Happy', 'Lucky',
  'Busy', 'Central', 'Local', 'Grand', 'Modern', 'Family', 'Village', 'Quality', 'Honest', 'Fine', 'Rose',
  'Blue', 'Green', 'Red', 'White', 'Thistle', 'Highland', 'Border', 'Harbour', 'Market', 'Bridge',
  'Anchor', 'Lantern', 'Beacon', 'Compass', 'Saltire', 'Heather',
];
