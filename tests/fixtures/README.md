# Cineplex fixtures

`theatre.html` is a minimal reconstruction of the live Scotiabank theatre page's Next.js data envelope. `seat-page.html` represents the seat-page shell observed at the supplied generic seat URL. These fixtures exclude scripts other than inert JSON, headers, cookies, browser state, payment data and account data.

The showtime and Vista seat fixtures use fabricated IDs, titles, timestamps and seat records. The field structure is based on [the published Cineplex response shapes](https://github.com/yinbri/cineplex-mcp/tree/master/test/fixtures). Fixtures exercise coordinate order, broken seats, accessibility positions and links with query data that the parser must discard.
