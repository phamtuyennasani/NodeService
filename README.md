# NodeService

NodeService là CRM tiếng Việt để quản lý yêu cầu viết bài AI, lịch viết, bản viết lại và các bản dịch theo từng website. Website Laravel hoặc PHP thuần có thể gọi API và gắn widget vào trang biên tập. CRM theo dõi hạn mức, chi phí AI và việc giao bài theo lịch qua webhook. Giao diện dùng React, Ant Design và Recharts, API dùng Fastify và dữ liệu lưu trong MongoDB.

## Chạy dịch vụ

Khuyến nghị Node.js 24 LTS. Dùng MongoDB Atlas hoặc MongoDB 7 trở lên chạy dưới dạng replica set hoặc sharded cluster để hỗ trợ transaction và change stream. Khi chạy cục bộ, có thể dùng replica set một nút. Lệnh `npm run build` cần Python 3 gọi được bằng `python` để đóng gói các bộ tích hợp.

```sh
npm ci
npx playwright install --with-deps chromium --only-shell
cp .env.example .env
openssl rand -base64 32
```

Điền chuỗi vừa tạo vào `ENCRYPTION_KEY`, địa chỉ MongoDB vào `MONGODB_URI` và URL CRM vào `APP_ORIGIN`. Với cấu hình mẫu cục bộ, khởi động MongoDB với `--replSet rs0`, chạy `rs.initiate()` trong `mongosh` một lần và đợi nút trở thành PRIMARY. Tài khoản MongoDB cần quyền tạo collection và quản lý chỉ mục trong cơ sở dữ liệu của ứng dụng. Khi dùng tài khoản đối tác, cấp thêm quyền cho các database của từng nhóm theo mục **Tài khoản đối tác** bên dưới. Giữ cùng một khóa mã hóa cho các tiến trình dùng chung cơ sở dữ liệu. Có thể đặt `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` hoặc `XAI_API_KEY` cho cấu hình cũ. Cách quản lý mới là mở **Nhà cung cấp AI** trong CRM, chọn **Cấu hình key** hoặc **Cấu hình kết nối**, rồi nhập key. NodeService mã hóa key bằng `ENCRYPTION_KEY` trước khi ghi vào MongoDB và chỉ hiển thị trạng thái đã cấu hình.

Đặt `CRM_ADMIN_EMAIL` trong `.env` thành địa chỉ đã xác minh của quản trị viên trước khi tạo tài khoản. Khai báo cấu hình SMTP trong `.env` để CRM gửi OTP tới địa chỉ này khi đăng nhập lần đầu.

```sh
npm run migrate
npm run admin -- quantri
npm run build
npm start
```

Khi phát triển, dùng `npm run dev:watch` để theo dõi mã nguồn, tự chạy lại build và khởi động lại dịch vụ sau mỗi thay đổi.

Để sửa giao diện CRM với Vite (tự cập nhật khi lưu file), chạy API bằng `npm run dev:web:api` và Vite bằng `npm run dev:web` ở hai terminal, rồi mở đúng `http://localhost:5173`. Đăng nhập và chữ ký trình duyệt gắn với `APP_ORIGIN`, nên `dev:web:api` đặt `APP_ORIGIN=http://localhost:5173` cho riêng tiến trình đó. Nếu mở CRM qua Vite trong khi API vẫn chạy với `APP_ORIGIN` mặc định, đăng nhập sẽ báo "Vui lòng thực hiện thao tác từ trang CRM."

Trong **Yêu cầu viết → Chi tiết**, nút **Xuất PDF** xuất hiện khi đã có nội dung bài viết. File PDF A4 giữ tiêu đề, danh sách, bảng và CSS inline an toàn; dàn ý đứng trước, bài viết bắt đầu ở trang mới. Không có dàn ý thì chỉ xuất bài viết. Nội dung dài tự nối trang để giữ đủ chữ, không ép vào đúng hai trang. Chromium headless ở bước cài đặt trên cần có trên máy/container chạy API cả khi cài bằng `npm ci --omit=dev`; không tự tải trình duyệt trong lúc xử lý yêu cầu. Linux cần các thư viện hệ thống do `--with-deps` cài đặt. Mỗi tiến trình giới hạn hai lượt render đồng thời, mỗi lượt tối đa 25 giây, 60 trang và 20 MB; API yêu cầu phiên CRM hợp lệ cùng chữ ký trình duyệt, giới hạn 6 lượt/phút cho mỗi khóa giới hạn lưu lượng hiện có. Nội dung HTML được lọc, tắt JavaScript và chặn tải mạng khi xuất.

Đăng nhập trên thiết bị mới yêu cầu OTP gửi tới email đã xác minh của tài khoản. Vào **Cài đặt → Email / SMTP** để cấu hình máy chủ, cổng, bảo mật, email gửi và thông tin đăng nhập SMTP; cổng 465 thường dùng TLS trực tiếp, cổng 587 dùng STARTTLS bắt buộc. Có thể dùng các biến `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM` và cặp `SMTP_USER`/`SMTP_PASSWORD` để khởi tạo khi chưa có cấu hình trong CRM. Không ghi OTP hoặc thông tin SMTP vào log. Khi tạo tài khoản bằng CLI, có thể cấp sẵn hộp thư do người vận hành đã xác minh qua `CRM_ADMIN_EMAIL`. Khi nâng cấp lên OTP, phiên đã gắn khóa trình duyệt và vẫn hợp lệ tiếp tục dùng được đến hạn thông thường: mở **Tài khoản** để xác minh email sau khi cấu hình SMTP, trước khi đăng xuất. Đăng nhập từ thiết bị chưa tin cậy không bỏ qua OTP khi thiếu email đã xác minh hoặc SMTP. Nếu không còn phiên hợp lệ, người vận hành cấp email bằng `npm run admin:email -- <username>` với `CRM_ADMIN_EMAIL` và mật khẩu hiện tại (nhập ẩn hoặc `CRM_ADMIN_PASSWORD`); lệnh này thu hồi toàn bộ phiên, thiết bị tin cậy và yêu cầu OTP cũ, không thay mật khẩu. Không đặt bí mật trực tiếp trong command line. Chi tiết xem [hướng dẫn bảo mật](docs/security.md).

Mở CRM và đăng nhập. Trong **Nhà cung cấp AI**, chọn OpenAI, Anthropic, xAI hoặc **OpenAI Compatible** để thêm mã model, đặt tên hiển thị và bật các model muốn cung cấp. OpenAI, Anthropic và xAI dùng **Cấu hình key** để nhập API key. Với OpenAI Compatible, mở **Cấu hình kết nối**, nhập Base URL của API tương thích OpenAI và API key. Ở bản cài mới, GPT-4.1 được bật sẵn. Sau đó cấu hình **Khách hàng**, **Website** và **Bảng giá model**. Thêm model vào danh sách cho phép khi cấu hình gói dịch vụ. [Mở CRM ở localhost](http://localhost:3210/)

Trong **Website → Kết nối API**, chọn **Cấp token** để lấy thông tin kết nối, rồi chọn **Đăng ký khóa ký** để dán khóa công khai do backend website tạo. Nếu website nhận bài theo lịch, dùng **Cấp khóa webhook** để lấy khóa xác minh webhook.

**URL webhook nhận bài** là tùy chọn khi thêm hoặc sửa website. Có thể để trống khi chỉ viết bài xem trước bằng API/widget. Để nhận bài tự động theo lịch, website cần cấu hình cả URL webhook và khóa webhook.

Để dùng nhiều API tương thích OpenAI, mở tab dạng kết nối **OpenAI Compatible** trong **Nhà cung cấp AI**, rồi bấm **Thêm provider**. Các provider nằm trong danh sách bên trong tab này; chọn một provider để quản lý cấu hình và model của nó. Mỗi kết nối có tên, Base URL, API key mã hóa và danh sách model riêng; **Kiểm tra kết nối** và ping model dùng đúng kết nối đang chọn. Hai provider có thể dùng cùng mã model API: CRM lưu mã nội bộ riêng để cấp quyền khách hàng, lên lịch và tính giá chính xác, rồi gửi mã model API thực khi gọi upstream. Widget hiển thị thêm tên kết nối để phân biệt. Cấu hình OpenAI Compatible cũ được hiển thị là **Kết nối mặc định** nếu chưa đổi tên; các lịch/model đã có được giữ nguyên. Các giới hạn OpenAI Compatible trong **Cài đặt** áp dụng riêng cho từng kết nối, với cửa sổ đồng thời/phút độc lập.

`npm start` chạy CRM, API, worker viết, worker giao bài và worker phân tích từ khóa trong cùng tiến trình. Khi triển khai thành các tiến trình độc lập, khởi chạy các lệnh sau và dùng chung `.env`. Chạy từ thư mục dự án để dịch vụ tìm được bản build và các migration.

```sh
npm start -- api
npm start -- writer
npm start -- webhook
npm start -- keyword
```

Khi nâng cấp từ bản cũ, dừng các tiến trình NodeService bản cũ trước khi chạy `npm run migrate` và khởi động bản mới. Migration thay chỉ mục token website và xóa trường `keyAI` dạng rõ khỏi các job cũ, đồng thời giữ các khóa đã mã hóa.

Khi vận hành qua HTTPS, đặt `NODE_ENV=production` và `APP_ORIGIN` bằng URL HTTPS thực tế của CRM. `GET /health` kiểm tra kết nối MongoDB. Mở **Hệ thống → Cài đặt** để điều chỉnh số luồng viết/giao, thời gian chờ, số lần thử, nghiên cứu và giới hạn theo nhà cung cấp mà không cần sửa code hoặc khởi động lại. Các giá trị `.env` như `WORKER_CONCURRENCY`, `WEBHOOK_CONCURRENCY` và các biến `*_CONCURRENCY`, `*_REQUESTS_PER_MINUTE`, `*_TOKENS_PER_MINUTE` là mặc định khi chưa lưu cấu hình CRM. Giới hạn nhà cung cấp được phối hợp qua MongoDB; số luồng viết/giao tính trên mỗi tiến trình đang chạy.

Xem [hướng dẫn bảo vệ CRM và triển khai reverse proxy](docs/security.md) trước khi mở dịch vụ ra Internet. Bản này bổ sung giới hạn lưu lượng/kết nối, chống dò mật khẩu dùng chung MongoDB, kiểm tra origin/CSRF và bảo vệ nội dung HTML. Phiên CRM yêu cầu cả cookie và chữ ký từ private key WebCrypto không cho xuất của trình duyệt; sao chép cookie đơn thuần không đủ truy cập. Chỉ lưu thay đổi trong **Cài đặt** (vận hành, giới hạn, lưu trữ và SMTP) cần nhập lại mật khẩu cho từng lần lưu. Các mục khác thao tác trực tiếp bằng phiên đăng nhập có chữ ký và CSRF. Đổi mật khẩu tài khoản vẫn cần mật khẩu hiện tại trong biểu mẫu. Nâng cấp đồng bộ API/CRM và chạy migration; phiên cũ chưa gắn khóa phải đăng nhập lại, còn phiên đã gắn khóa hợp lệ có thể hoàn tất thiết lập email như hướng dẫn ở trên. Production cần HTTPS, WebCrypto và IndexedDB. Cơ chế này không bảo vệ tuyệt đối khi mã độc điều khiển chính trình duyệt. Giới hạn trong Node.js không thay thế CDN/WAF hoặc bảo vệ DDoS của hạ tầng.

Khi thử với Laravel trên máy cục bộ, đặt `ALLOW_LOCAL_WEBHOOKS=true` để gửi webhook đến địa chỉ nội bộ.

Mỗi yêu cầu viết ngay, viết lại hoặc theo lịch tự chạy qua nghiên cứu khi được bật, lập dàn ý, viết bản nháp và kiểm tra SEO. Trường `use_research` cho phép chọn có dùng dữ liệu tìm kiếm web làm tư liệu hay không. Mặc định là `true` để giữ nguyên hành vi hiện có; đặt `false` để bỏ qua lượt tìm kiếm cho yêu cầu đó. Nếu dàn ý lỗi hoặc vượt ngân sách prompt, worker tiếp tục viết từ yêu cầu và tư liệu nghiên cứu. Với lỗi hình thức có thể sửa như thiếu tiêu đề/mô tả, cấu trúc đề mục, đoạn lặp, slug, độ dài theo yêu cầu và đoạn văn dài, hệ thống thử chỉnh tối đa hai lượt. Chỉ tiếp tục khi đã sửa được lỗi nhưng vẫn còn lỗi có thể sửa, và chỉ nhận bản chỉnh giữ các tiêu chí hình thức đã đạt. Độ dài dùng ngân sách yêu cầu ±15%, trong giới hạn 600–2.500 từ. Đây là checklist biên tập nội bộ; nguyên cụm từ khóa, vị trí từ khóa, mật độ, mốc ký tự metadata và việc thiếu liên kết nội bộ chỉ là tham khảo, không cộng/trừ điểm hoặc tự kích hoạt lượt AI để tăng điểm. Cảnh báo SEO không làm bài viết bị lỗi. Bản nháp hợp lệ được lưu trước lượt chỉnh để phục hồi và giao bài nếu tiến trình gián đoạn.

### Phân tích từ khóa

Mở **Vận hành → Phân tích từ khóa**, chọn website và nhập chủ đề/sản phẩm/dịch vụ. Mặc định dùng **Keyword Tool Guest MCP** miễn phí, không cần tài khoản hay API key. Website chưa có bài hoặc Search Console vẫn dùng được. Mỗi lượt lấy tối đa 100 gợi ý từ Google; tối đa 5 dòng có số liệu cache khi sẵn có. CRM ghi rõ Guest chưa xác nhận phạm vi và kỳ thống kê của cache; thiếu số liệu không phải là 0 và cạnh tranh Ads không phải độ khó SEO.

Có thể xem kết quả nguồn miễn phí trước hoặc bật **Nhờ AI chọn và nhóm chủ đề**, chọn model có khóa dịch vụ trong nhóm quản lý. AI chỉ chọn ID từ khóa nguồn, nêu intent dự kiến, góc viết và lý do; không tự tạo metric. Lượt AI có trần dự tính chi phí, ghi usage và phí riêng trong `keyword_attempts`, không cộng vào chi phí/hạn mức bài viết. Nút **Viết bài / Dùng để viết bài** mở form hiện có; tiêu chí được backend xác minh theo website/khách hàng/ngôn ngữ rồi lưu trong job.

**Cài đặt → Từ khóa** quản lý hạn mức riêng từng khách hàng, thời gian dùng lại kết quả, trần AI và kết nối Guest/Pro. Guest được giới hạn dùng chung qua database root để nhiều provider không tự nhân hạn mức 60 request/giờ, 120/ngày. Kết quả/lịch sử/cấu hình nằm riêng trong từng workspace. Xem lại cùng tiêu chí trong thời hạn dùng lại không gọi nguồn hoặc trừ thêm lượt. Khi có thuê bao, chủ động chọn Pro và nhập API key đã đăng ký; CRM mã hóa khóa và không tự mua/nâng cấp gói. Lưu cài đặt từ khóa yêu cầu nhập lại mật khẩu; phân tích/xem/chọn không yêu cầu. Xem [hướng dẫn và giới hạn](docs/keyword-discovery.md).

### Nội dung tạo với hỗ trợ AI

Kết quả bài mới có `Title` (tên bài/H1) và `SeoTitle` (tiêu đề SEO cho thẻ HTML `title`) riêng biệt. CRM và widget hiển thị cả hai; API lấy kết quả và webhook giữ nguyên `SeoTitle`. Map `SeoTitle` vào ô SEO của website, ví dụ `SeoTitle: '[name="seo[title][$lang]"]'`. Bản dịch chuyển ngữ cả hai tiêu đề. Bài cũ chưa có `SeoTitle` vẫn đọc được; giao diện/widget dùng `Title` làm dự phòng, không tự tạo tiêu đề SEO mới cho lịch sử.

Bộ kiểm tra SEO phiên bản 2 ưu tiên lỗi hình thức thay cho việc ép nguyên cụm từ khóa. Trong **Yêu cầu viết → Chi tiết → Nguồn nghiên cứu**, CRM lưu URL và trích đoạn dùng khi viết để người biên tập đối chiếu với dàn ý. Nghiên cứu DuckDuckGo chọn vùng theo ngôn ngữ bài viết khi có hỗ trợ. [Quy trình nội dung và giới hạn kiểm tra](docs/content-quality.md) · [Đồng bộ bộ chấm Laravel](docs/laravel-seo.md).

Chính sách viết áp dụng cho cả dàn ý, bài mới/viết lại và lượt chỉnh sửa: giải đáp nhu cầu người đọc, có giá trị bổ sung từ cách giải thích và dữ liệu có thật; không tạo biến thể hàng loạt chỉ để lấy thứ hạng, không bịa tác giả/chuyên môn/trải nghiệm hay xác nhận đã được kiểm duyệt. Tiêu đề và mô tả phải khớp nội dung, không giật tít hoặc thêm lời hứa thiếu căn cứ. Độ dài là mục tiêu theo chủ đề, không ép lặp từ hoặc thêm nội dung đệm cho đủ điểm. Nghiên cứu hiện tại là trích đoạn tìm kiếm, chưa phải toàn văn hay kiểm chứng độc lập; không đủ căn cứ thì bỏ khẳng định, không giả vờ đã xác minh hoặc gọi thông tin là mới nhất.

Trước khi xuất bản, người biên tập phải kiểm tra toàn bộ bài, tiêu đề, mô tả, ngày áp dụng, thông tin tác giả và liên kết; bổ sung dữ liệu/trải nghiệm thực tế được phép sử dụng và rà soát bài trùng chủ đề. Các tư liệu hoặc ghi chú trong dàn ý không thay thế bước đối chiếu nguồn gốc. CRM không thực hiện kiểm chứng sự thật tự động, không chứng nhận tuân thủ Google và không bảo đảm thứ hạng. Nhãn **Đã viết/Đã giao** chỉ là trạng thái xử lý/giao webhook; Laravel nên lưu thành bản nháp để con người duyệt trước khi xuất bản. Điểm SEO vẫn giữ cấu trúc tương thích Laravel và chỉ là checklist nội bộ.

Website nên cân nhắc giải thích cách dùng tự động hóa ở vị trí phù hợp với độc giả (ví dụ trang quy trình biên tập); chỉ nêu người duyệt, bằng cấp và việc đã kiểm chứng khi có thật. Hệ thống không tự chèn một tuyên bố đã được chuyên gia kiểm duyệt vào bài. Nếu dùng dữ liệu sản phẩm/hình ảnh AI trong Merchant Center hoặc thêm structured data/alt text ở Laravel, cần kiểm tra và thực hiện các yêu cầu riêng tương ứng; luồng bài viết này chưa triển khai các bước đó. Tham khảo [hướng dẫn dùng nội dung generative AI của Google](https://developers.google.com/search/docs/fundamentals/using-gen-ai-content).

Mục **Yêu cầu viết** hiển thị giai đoạn đang chạy, lịch sử từng lượt gọi AI và tab **Kiểm tra SEO** cho bài hoàn tất. **Tổng quan** hiển thị yêu cầu đang xử lý và số luồng đang hoạt động. Chi phí dàn ý, viết và chỉnh SEO được ghi riêng cho key dịch vụ. `AI_TIMEOUT_MS` là thời gian tối đa không nhận dữ liệu stream. Mỗi chunk mới gia hạn timeout này. `AI_OUTLINE_TIMEOUT_MS` và `AI_SEO_REPAIR_TIMEOUT_MS` cho phép đặt riêng thời gian chờ khi không nhận chunk cho dàn ý và chỉnh SEO. Dàn ý mặc định theo `AI_TIMEOUT_MS`, còn chỉnh SEO mặc định 90 giây.

CRM nhận thay đổi job, chi phí AI và trạng thái giao webhook qua SSE từ MongoDB change stream, kể cả khi API và worker chạy ở các tiến trình riêng. Danh sách chỉ tải lại thông tin của job thay đổi; khi kết nối được khôi phục hoặc quay lại tab, CRM đối chiếu lại dữ liệu để bù các sự kiện bị lỡ. Trang Tổng quan kiểm tra thêm hoạt động hiện tại mỗi 10 giây và báo cáo mỗi 60 giây khi tab hiển thị, để cập nhật heartbeat và bù gián đoạn sự kiện mà không tải lại cả trang.

**Tổng quan** ưu tiên lỗi viết, lỗi giao bài và lease cần phục hồi. Các cảnh báo và hàng đợi theo khách hàng/website, độc lập khoảng ngày; chỉ số sản lượng và chi phí theo kỳ đã chọn. Worker gửi heartbeat vào `worker_heartbeats` mỗi 5 giây, hết hiệu lực sau 15 giây: số tiến trình và tổng luồng nhận việc là toàn hệ thống, tách khỏi cấu hình luồng mỗi tiến trình. Lượt kiểm tra / xử lý đang chạy bao gồm kiểm tra hàng đợi và phục hồi lease. Worker đang drain hoặc không đọc được cài đặt vẫn báo còn sống nhưng không cộng vào công suất nhận việc. Trạng thái kết nối trực tiếp dựa trên SSE; snapshot hoạt động quá 30 giây báo chưa cập nhật được. Bộ lọc Tổng quan được giữ trong URL để tải lại hoặc dùng Back/Forward.

Nút **Xem dạng lịch** cạnh **Làm mới** mở lịch bài viết theo tháng, giữ bộ lọc khách hàng/website và bắt đầu ở tháng cuối của khoảng ngày báo cáo. Mỗi ngày có số bài **Lên lịch**, **Đã viết** và **Đã giao**; chọn ngày để xem đủ 24 giờ, chuyển ngày hoặc trở lại tháng. Số lên lịch tính theo giờ hẹn và bỏ yêu cầu đã hủy; số đã viết tính theo giờ hoàn tất thành công; số đã giao tính theo giờ giao thành công đầu tiên của mỗi bài trong ngày. Tất cả dùng giờ Việt Nam (UTC+7), bao gồm cả bài dùng key cá nhân vì đây là số liệu hoạt động, không phải chi phí. Lịch tự cập nhật khi nhận sự kiện bài viết, khi quay lại tab và theo chu kỳ báo cáo; có nút làm mới thủ công. Dữ liệu tổng hợp lấy từ `GET /api/crm/dashboard/calendar?month=YYYY-MM&date=YYYY-MM-DD` (`date` là tùy chọn để lấy số liệu giờ), không bị giới hạn bởi phân trang danh sách.

CRM chỉ ghi nhận chi phí AI cho các bài dùng **key dịch vụ theo hạn mức được cấp**, hiển thị bằng **Việt Nam đồng (₫)** trên dashboard, danh sách yêu cầu và từng lượt gọi. **Key cá nhân không theo dõi chi phí**, kể cả dữ liệu chi phí key cá nhân còn lưu từ trước cũng không được cộng vào báo cáo. Đặt số VND cho 1 USD tại **Cài đặt → Vận hành**; `USD_TO_VND` trong `.env` (mặc định `25000`) chỉ là giá trị khởi tạo. Đây là tỷ giá do quản trị viên đặt, không tự cập nhật theo thị trường. Chi phí dịch vụ vẫn lưu USD và được quy đổi khi đọc báo cáo, vì vậy tỷ giá mới cũng áp dụng cho chi phí lịch sử đang hiển thị. Các tổng được cộng trước khi làm tròn để hiển thị; chi phí dương dưới 1 đồng hiển thị `< 1 ₫`, còn chi phí chưa xác định hiển thị `Chưa có dữ liệu chi phí`. CRM không yêu cầu thao tác đối soát.

### Cài đặt vận hành và lưu trữ

Cấu hình CRM được lưu trong collection `runtime_settings`, dùng chung cho các máy kết nối cùng database, kiểm tra lại tối đa mỗi 5 giây. Lưu cấu hình có kiểm tra phiên bản để tránh hai quản trị viên ghi đè thay đổi của nhau. Tác vụ đang chạy giữ cấu hình lúc nhận việc; giảm số luồng không hủy tác vụ đó. Số lần thử gồm lần đầu tiên và được xét khi kết thúc lần chạy hoặc phục hồi lease; một lần thử đã chờ trong hàng đợi vẫn có thể được xử lý sau khi giảm giới hạn. Nút **Điền mặc định** chỉ điền biểu mẫu từ cấu hình khởi động của máy API hiện tại, cần bấm **Lưu cài đặt** để áp dụng.

Tab **Email / SMTP** có nút lưu riêng và **Kiểm tra kết nối** cho cấu hình đã lưu. Kiểm tra chỉ kết nối/TLS/xác thực SMTP, không gửi email và không xác nhận email sẽ vào hộp thư. Cấu hình lưu riêng tại `crm_mail_settings`, ưu tiên hơn biến môi trường, áp dụng ngay cho lượt gửi OTP tiếp theo. Mật khẩu được mã hóa bằng `ENCRYPTION_KEY` và không trả lại qua API; để trống giữ mật khẩu cũ khi máy chủ, cổng, chế độ bảo mật và tài khoản SMTP không đổi. Thay một trong các thông tin này cần nhập lại mật khẩu nếu có dùng xác thực. Để trống tài khoản SMTP sẽ bỏ thông tin đăng nhập, chỉ dùng cho máy chủ chuyển tiếp cho phép gửi không cần xác thực. Lưu SMTP yêu cầu xác nhận mật khẩu tài khoản CRM. Kiểm tra kết nối SMTP chạy trực tiếp với cấu hình đã lưu. Sau khi lưu SMTP, mở **Tài khoản** để xác minh email nhận OTP.

**Lưu trữ dữ liệu** mặc định tắt tự xóa (`0` ngày). Có thể đặt riêng thời gian lưu yêu cầu viết và lịch sử giao bài. Dọn dẹp chỉ chọn yêu cầu hoàn thành/thất bại/đã hủy, bỏ qua lượt giao đang chờ/đang gửi và bài nguồn còn được yêu cầu viết lại đang chờ/đang viết sử dụng. Xóa yêu cầu sẽ xóa nội dung bài, lịch sử AI, lượt giao và chi phí liên quan, ảnh hưởng báo cáo lịch sử; hạn mức đã tiêu thụ vẫn giữ nguyên. Chỉ xóa lịch sử giao không xóa bài viết. Bật hoặc rút ngắn thời gian lưu cần xác nhận trong giao diện.

Các tiến trình `api`, `writer`, `webhook` đều có thể dọn dẹp với lịch và lease phối hợp qua MongoDB. Đợt đầu chờ hết chu kỳ sau khi lưu; mỗi đợt xử lý tối đa 50 yêu cầu và 100 lượt giao độc lập để tránh giao dịch quá lớn. Backlog lớn cần nhiều chu kỳ. Kết nối database, `ENCRYPTION_KEY`, tên miền/cổng, cấu hình bảo mật và khóa bí mật vẫn ở biến môi trường; API key nhà cung cấp được quản lý tại **Nhà cung cấp AI**. Không đổi `ENCRYPTION_KEY` khi thay các cài đặt vận hành.

Xóa bài đã hoàn tất không hoàn lại lượt viết đã dùng trong kỳ. Xóa yêu cầu còn chờ sẽ giải phóng lượt giữ tương ứng.

## Tài khoản khách hàng cá nhân

### Cấp tài khoản, tín dụng theo bài hoặc Credit

1. Root hoặc đối tác vào **Khách hàng → Thêm khách hàng**. Với khách có sẵn, mở **Chỉnh sửa**. Xác nhận địa chỉ email đúng chủ sở hữu trước khi đánh dấu **Cấp tài khoản CRM cá nhân**, nhập tên đăng nhập và mật khẩu ban đầu từ 12 đến 256 ký tự. Tên đăng nhập và email nhận OTP phải duy nhất trong toàn CRM.
2. Trong **Gói viết bài**, chọn **Chỉ dùng API key riêng**, **Cấp tín dụng tháng theo số bài** hoặc **Cấp Credit theo chi phí AI**. Có thể giới hạn độ dài và thời gian hiệu lực. Khi để trống hạn mức ngày cho tài khoản cá nhân, khách có thể dùng hết hạn mức tháng còn lại trong ngày.
3. Lưu hồ sơ và chuyển thông tin đăng nhập cho khách qua kênh riêng. Khách đăng nhập cùng địa chỉ CRM, xác minh OTP trên thiết bị mới rồi đổi mật khẩu trong menu tài khoản. Hệ thống cần SMTP của nhóm hoặc SMTP mặc định của root.
4. Khi sửa hồ sơ, bỏ chọn **Cho phép đăng nhập CRM** để khóa tài khoản hoặc nhập mật khẩu mới để đặt lại. Hai thao tác này thu hồi phiên và thiết bị tin cậy. Khóa đăng nhập ngăn truy cập CRM và tạm dừng quyền dùng key đã lưu trong CRM trên widget. Các lịch đã tạo và token website vẫn có hiệu lực. Nếu muốn ngừng các lịch hoặc kết nối, hãy hủy lịch hoặc thu hồi token tương ứng. Khách tự đổi email nhận OTP trong **Tài khoản**. Sửa email liên hệ trong hồ sơ khách hàng sẽ giữ nguyên email đăng nhập.

Vai trò `customer` chỉ được phép dùng các chức năng cá nhân trong nhóm đã cấp tài khoản. Hồ sơ cũ không tự có quyền đăng nhập. Tạo tài khoản cho hồ sơ cũ sẽ cho phép khách quản lý cả website và xem các bài hiện có của hồ sơ đó. Khi quản trị viên chuyển quyền sở hữu một website chưa có lịch sử qua API, hệ thống thu hồi các khóa cũ. Chủ mới cần thiết lập lại kết nối.

### Hai cách cấp hạn mức

| Gói | Cấu hình khi tạo hoặc sửa khách | Cách tính |
|---|---|---|
| Tín dụng theo bài | Số bài/tháng và ít nhất một model được phép | Một bài viết thành công dùng một lượt. |
| Credit theo chi phí AI | Credit/tháng và số đồng chi phí AI cho 1 Credit, mặc định 1đ | CRM tính tổng chi phí của các lần gọi AI cho bài viết rồi quy đổi sang Credit. |

- Với Credit, quản trị viên không cần chọn model trong hồ sơ khách. Khách tự chọn từ các model đang bật của nhóm, có key dịch vụ và đơn giá dương đang hiệu lực trong **Bảng giá model**. Model mới đủ điều kiện sẽ tự xuất hiện. Cả hai gói cho phép viết bằng API key riêng mà không dùng hạn mức.
- CRM và widget hiển thị số Credit cần tạm giữ theo model và độ dài. Hệ thống làm tròn độ dài lên từng 100 từ trong giới hạn gói, tính ngân sách cho dàn ý, bản thảo và tối đa hai lần sửa SEO. Ngân sách dùng đơn giá đầu vào, đầu ra, phí từng yêu cầu và mức giá cao nhất trong các loại bộ nhớ đệm hoặc ngữ cảnh đã cấu hình. Khi lên lịch, số dư ngày và tháng được tính theo ngày hẹn.
- Ví dụ, bài cần giữ 1.500 Credit và khách chỉ còn 600 Credit thì hệ thống từ chối trước khi gọi AI. Khách có thể rút ngắn bài, chọn model khác hoặc dùng API key riêng. Với 1đ/Credit, nếu đã giữ 1.500 và tổng chi phí là 425đ thì trừ 425 Credit, hoàn 1.075 Credit.
- Mỗi bài có một ngân sách chung. Trước mỗi lần gọi, worker kiểm tra giá đang hiệu lực và ngân sách còn lại, kể cả khi thử lại hoặc khôi phục sau gián đoạn. Worker tính kích thước dữ liệu thực gửi theo byte UTF-8, cộng phần dự phòng cho giao thức và giới hạn số token đầu ra. Nếu không đủ để sửa SEO, CRM giữ bản thảo đã có. Nếu giá tăng trước khi bắt đầu viết hoặc lịch cũ giữ quá ít, worker dừng và giải phóng khoản giữ chưa sử dụng.
- Khi nhận yêu cầu, CRM chốt tỷ giá USD/VND và số đồng cho một Credit. Tổng phí gồm các lượt gọi AI có tính phí, kể cả khi phải thử lại, bài bị lỗi hoặc khách hủy sau khi AI đã chạy. Ưu tiên chi phí do nhà cung cấp trả về, còn lại dùng lượng token thực tế và đơn giá của từng lượt. Tổng được quy đổi một lần, làm tròn đến 0,01 Credit, tối thiểu 0,01 nếu có chi phí. Lượt bị từ chối trước khi phát sinh phí được hoàn toàn bộ.
- **Chờ đối soát** xuất hiện khi thiếu dữ liệu tính phí hoặc nhà cung cấp báo tổng vượt khoản giữ. CRM duy trì khoản giữ, không tự miễn phần vượt hay trừ thêm ngoài ngân sách. Tại **Khách hàng → Lịch sử hạn mức**, quản trị viên bấm **Chờ đối soát**, kiểm tra hóa đơn và nhập tổng chi phí AI của cả bài bằng đồng. Chỉ bấm **Chốt chi phí** sau khi đã thỏa thuận phần chênh lệch với khách. Hệ thống kiểm tra đủ hạn mức ngày và tháng của kỳ gốc, bảo vệ tiền giữ cho bài khác và chỉ cho chốt một lần.
- Trước khi mở gói Credit, cập nhật bảng giá của từng model và đồng bộ lại giá xAI để lấy riêng đơn giá đầu vào, đầu ra và ngữ cảnh dài. Cơ chế này phụ thuộc vào giá được cấu hình và việc nhà cung cấp tuân thủ giới hạn token. Phụ phí bên ngoài bảng giá hoặc sai lệch hóa đơn cần được đối soát riêng.
- Hạn mức cấp lại theo tháng dương lịch ở Việt Nam. Khi đổi gói, hai loại hạn mức được theo dõi riêng, không quy đổi số bài cũ thành Credit. Các yêu cầu đã nhận giữ nguyên loại hạn mức. Khi tạo gói theo API, dùng `key_mode: "service"` với `quota_mode: "articles"` hoặc `"credits"`. Gói cũ thiếu `quota_mode` vẫn tính theo bài. Với Credit, `monthly_limit` và `daily_limit` là số Credit, `credit_value_vnd` mặc định 1 và `allowed_models` được để trống.

### Viết và hẹn đăng

- Vào **Website → Thêm website** để nhập tên và tên miền. Để nhận bài theo lịch, cấu hình URL HTTPS, mở **Kết nối API → Cấp khóa webhook** và cài khóa vào backend của website. Khóa chỉ hiển thị khi cấp. Xem [cách nhận và xác nhận bài](#nhận-webhook-trong-laravel). Website chỉ nhận webhook không cần cấp token gọi API.
- Vào **API key riêng** để lưu Base URL, API key và mã model OpenAI Compatible dùng chung cho các website của mình. CRM mã hóa key cùng địa chỉ kết nối, không trả key đã lưu cho trình duyệt. Khi thay hoặc xóa kết nối, các yêu cầu đã nhận vẫn dùng bản mã hóa lúc tạo. Key nhập theo từng bài chỉ dùng cho yêu cầu đó.
- Trong **Bài viết & lịch đăng**, chọn **Viết bài ngay** để lấy nội dung trong CRM hoặc **Lên lịch đăng** để gửi về website. Chọn **Tín dụng** hoặc **Credit** theo gói được cấp, **Key đã lưu** hoặc **Nhập key riêng**. Hết tín dụng thì khách vẫn có thể chọn key riêng. CRM không tự đổi nguồn thanh toán.
- CRM giữ một lượt hoặc số Credit tạm tính khi tạo yêu cầu, tính theo tháng và ngày hẹn ở Việt Nam (UTC+7). Viết thành công sẽ tính theo gói. Hủy trước khi gọi AI sẽ hoàn toàn bộ khoản giữ. Với gói theo bài, lỗi viết cuối cùng được hoàn lượt. Với Credit, chỉ trừ các khoản đã phát sinh và trả phần dư. Lỗi giao bài không hoàn chi phí viết. Dùng key riêng không trừ tín dụng.
- Nếu mất kết nối khi gửi, giữ nguyên nội dung và bấm lại trong cùng cửa sổ soạn bài. CRM nhận ra yêu cầu cũ và chỉ giữ một lượt. Nếu đã đóng cửa sổ hoặc tải lại trang, kiểm tra danh sách bài trước khi tạo yêu cầu mới.
- Với **Lên lịch đăng**, worker có thể bắt đầu chuẩn bị bài trước tối đa 15 phút và chỉ giao bài từ giờ đã chọn. Nếu bài chưa xong, CRM gửi khi hoàn tất. Mở chi tiết để hủy lịch. Sau khi bắt đầu viết, có thể hủy việc giao trước lần gửi đầu tiên, bài viết thành công vẫn tính lượt. Các lịch viết cũ của quản trị viên và API website tiếp tục bắt đầu viết vào giờ hẹn.
- Website quyết định việc xuất bản. Trạng thái **Đã giao** xác nhận website đã lưu bài và trả mã bài. Nếu website chỉ hỗ trợ bản nháp, bài vẫn chờ duyệt ở đó.

### Viết bằng widget trên website cá nhân

Khách chỉ cần vào CRM khi thiết lập hoặc đổi quyền. Sau đó, biên tập viên đăng nhập hệ quản trị của website và bấm **Viết bài AI** ngay trong form. Widget không cần phiên CRM, URL webhook hay khóa webhook.

1. Trong **Website**, chọn đúng tên miền trang biên tập, mở **Widget viết bài** và tải ZIP Laravel hoặc PHP thuần. Cài theo hướng dẫn ngay trong tab này.
2. Trong **Kết nối API**, cấp token và lưu trên máy chủ website. Tạo cặp khóa trên máy chủ rồi bấm **Đăng ký khóa ký** để đăng ký khóa công khai. Giới hạn trang biên tập và các route tích hợp, đặc biệt route cấp chữ ký, cho người được phép dùng AI của website.
3. Widget dùng chung hạn mức ngày và tháng với CRM và các website khác của khách. Với gói theo bài, mỗi bản gốc hoặc bản dịch thành công dùng một lượt. Với Credit, mỗi bản được tính theo chi phí AI của bản đó. Nếu hết hạn mức, người dùng có thể chọn key riêng.
4. Để dùng key cá nhân mà không chuyển key cho website, lưu kết nối ở **API key riêng**, vào **Website → chọn website → Widget viết bài → Cho widget dùng key CRM**. Xác nhận tên miền và model. Tùy chọn này mặc định tắt. Tất cả biên tập viên được website cho phép sử dụng widget có thể phát sinh chi phí qua key này.
5. Trong widget, chọn **Dùng key riêng** nếu muốn dùng key thay cho tín dụng. Nếu tài khoản chỉ được dùng key riêng, widget dùng nguồn này ngay. Nếu có cả key tại website và key CRM, chọn **Kết nối riêng** để phân biệt. Nút **Áp dụng** điền bài vào form, biên tập viên lưu hoặc đăng bằng chức năng của website.

Khi đóng rồi mở lại bản nháp trên cùng trang, widget kiểm tra lại quyền và giữ nguồn viết đã chọn nếu còn dùng được. Nếu nguồn đã thay đổi, hãy xác nhận nguồn mới trước khi viết. Nếu mất kết nối khi gửi lượt tín dụng cuối, giữ nguyên nội dung rồi bấm **Viết ngay** để lấy lại yêu cầu vừa gửi.

Bấm **Tắt quyền dùng key CRM** để ngừng cho website dùng key đã lưu. Đổi tên miền, đổi hoặc thu hồi token, đổi khóa ký, thay hoặc xóa kết nối AI cũng làm mất quyền đó. Mở lại widget để cập nhật. Bài đã nhận trước đó tiếp tục xử lý. Để ngắt cả widget và API của website, chọn **Kết nối API → Thu hồi token**.

## Tài khoản đối tác

CRM có ba vai trò. **Khách hàng cá nhân** quản lý các website, kết nối AI và bài viết của chính mình. **Root** cấp tài khoản và quản lý các nhóm đối tác. **Provider** là tài khoản quản trị của một nhóm đối tác, có khách hàng, website, hạn mức, bài viết, lịch giao và báo cáo riêng. Mục **Nhà cung cấp AI** tiếp tục dùng để cấu hình các dịch vụ AI trong nhóm đang quản lý.

1. Root vào **Hệ thống → Đối tác → Thêm đối tác**, nhập tên nhóm, tên đăng nhập, email nhận OTP và mật khẩu ban đầu từ 12 ký tự. Root cần xác nhận đúng email của đối tác trước khi cấp tài khoản.
2. Đối tác đăng nhập tại cùng địa chỉ CRM bằng tài khoản được cấp và OTP gửi tới email đó. CRM tự đưa tài khoản vào nhóm của mình.
3. Đối tác cấu hình **Nhà cung cấp AI**, **Bảng giá model**, **Cài đặt**, rồi tạo khách hàng và website. Các cài đặt vận hành, tỷ giá, giới hạn AI, lưu trữ và SMTP chỉ áp dụng trong nhóm đó.
4. Root chọn **Quản lý** ở danh sách đối tác hoặc dùng bộ chọn **Nhóm quản lý** trên đầu trang để xem và quản lý dữ liệu của nhóm. Chọn **Nhóm root** để trở lại dữ liệu hiện có. Lựa chọn được nhớ riêng cho từng tab.

Mỗi đối tác bắt đầu với danh mục model và thông số vận hành mặc định của dịch vụ, tự nhập API key của mình. Key AI trong `.env` hoặc key đã lưu của root không được cấp cho đối tác. SMTP cũng được cấu hình riêng trong nhóm. Khi đối tác chưa có SMTP riêng, hệ thống dùng SMTP của root để gửi OTP đăng nhập và xác minh email, giúp tài khoản mới vào được CRM. Thông tin SMTP của root không được trả về giao diện đối tác. Nếu SMTP riêng đã được cấu hình nhưng gửi lỗi, cần sửa cấu hình đó.

Root có thể đổi tên nhóm, khóa/mở khóa và đặt lại mật khẩu đối tác. Khóa nhóm thu hồi phiên đăng nhập, thiết bị tin cậy và OTP đang chờ, đồng thời chặn API/widget của website thuộc nhóm. Worker ngừng nhận việc mới khi cập nhật trạng thái trong tối đa khoảng 4 giây và chờ lượt đang xử lý kết thúc. Mở lại nhóm cho phép đăng nhập lại và tiếp tục hàng đợi. Đặt lại mật khẩu cũng thu hồi các phiên và OTP cũ. Nhà cung cấp không được tạo tài khoản đối tác khác hay chuyển sang nhóm khác bằng API.

### Lưu trữ và vận hành nhiều nhóm

Tài khoản, phiên đăng nhập, danh sách đối tác và bảng định tuyến website nằm trong database `MONGODB_DATABASE`. Dữ liệu nghiệp vụ của mỗi đối tác nằm trong một database riêng cùng MongoDB deployment, tên `crm_p_` cộng 32 ký tự hash từ tên database gốc và ID đối tác. Dữ liệu cũ tiếp tục thuộc nhóm root. Tạo website hoặc đổi/thu hồi token cập nhật bảng định tuyến cùng transaction, nên API và widget hiện có tự chọn đúng nhóm theo website/token, không cần bổ sung ID đối tác vào bộ tích hợp.

Tài khoản MongoDB của dịch vụ cần quyền tạo database, collection, index và đọc/ghi trên database gốc cùng các database `crm_p_*`, bao gồm transaction xuyên các database này. Sao lưu và khôi phục phải bao gồm database gốc, tất cả database đối tác và khóa `ENCRYPTION_KEY`. Giữ nguyên tên database gốc khi khôi phục vì nó tham gia cách xác định database đối tác.

Các vai trò `all`, `api`, `writer`, `webhook` tự phát hiện nhóm mới hoặc bị khóa theo chu kỳ khoảng 4 giây. Số luồng viết/giao tính riêng cho mỗi nhóm trên mỗi tiến trình, nên tổng tải tăng theo số nhóm hoạt động. Giới hạn nhà cung cấp và lịch dọn dữ liệu được phối hợp qua MongoDB của đúng nhóm. Khi nâng cấp, cập nhật đồng bộ tất cả tiến trình để worker và API cùng hỗ trợ nhóm đối tác.

## Tích hợp Laravel và PHP thuần

Chọn website trong CRM rồi mở **Hướng dẫn tích hợp** với tài khoản quản trị hoặc **Widget viết bài** với tài khoản cá nhân. CRM hiển thị phiên bản, đoạn cấu hình mẫu và nút tải ZIP cho hai bộ sau.

- **Laravel 10–13** dùng bộ chép file vào ứng dụng và chỉnh `AIConfig` theo form biên tập. [Hướng dẫn bộ Laravel](integrations/laravel-upload/README.md)
- **PHP thuần 8.2+** dùng Composer hoặc autoloader trong ZIP, có HTTP client tự ký, helper widget và trang mẫu. [Hướng dẫn bộ PHP thuần](packages/php-crm-ai/README.md)

Các ZIP được tạo trong `dist/packages` khi build. Laravel cũng có thể tích hợp qua package Composer riêng với Blade component và lệnh Artisan. [Package Composer cho Laravel](packages/laravel-crm-ai/README.md) · [Quy trình đóng gói ZIP](docs/integration-downloads.md)

## API cho website

Để chèn liên kết nội bộ, nhập **URL danh mục liên kết** HTTPS công khai cùng tên miền website, lưu rồi chọn **Kiểm tra danh mục**. Endpoint trả JSON dạng `{ "items": [...] }` với `id`, `url`, `title`, `summary` và `categories` tùy chọn cho mỗi mục. Website chỉ cung cấp trang đã xuất bản cùng URL canonical thực. API đẩy `POST /v1/site-content` vẫn dùng được khi chưa cấu hình URL danh mục. [Hướng dẫn cấu hình danh mục](docs/laravel-internal-links.md)

Trước lượt viết, CRM lấy danh mục và lưu vào bộ nhớ đệm trong năm phút. CRM so khớp từ khóa và ngữ cảnh dàn ý với tiêu đề, tóm tắt và danh mục để chọn tối đa 8 ứng viên. AI có thể chọn tối đa 3 trang đích trong chính lượt viết. CRM đối chiếu các URL trước khi lưu bài. Tab **Liên kết nội bộ** trong chi tiết yêu cầu hiển thị kết quả đối chiếu theo danh mục. [Cách chọn và kiểm tra liên kết](docs/laravel-internal-links.md)

Backend website gửi header `Authorization: Bearer <site_token>` và `Accept: application/json`. Khi tạo một yêu cầu, sinh một mã duy nhất, lưu cùng yêu cầu và gửi mã đó qua `Idempotency-Key`. Dùng lại mã khi thử gửi cùng yêu cầu sau lỗi mạng.

Sau nâng cấp, website cần đăng ký khóa công khai EC P-256 tại **Website → Kết nối API → Đăng ký khóa ký**. Các API dùng site token yêu cầu thêm `X-Site-Proof` do khóa riêng của backend website ký. Với bộ Laravel, mở `route('crm-ai.settings')` (mặc định `/crm-ai/settings`, tùy prefix đã cấu hình), tạo khóa máy chủ rồi sao chép khóa công khai để đăng ký. Xem [cách ký yêu cầu và chống dùng lại cho PHP](docs/security.md#khóa-ký-máy-chủ-website). Widget lấy chữ ký từng lượt qua endpoint PHP đã xác thực trước khi gửi trực tiếp tới CRM.

| Thao tác | Endpoint | Payload hoặc kết quả |
| --- | --- | --- |
| Tạo lịch | `POST /v1/article-jobs` | Gửi trường viết và `scheduled_at` theo ISO 8601 có múi giờ. HTTP 202 trả `job_id` và `version`. |
| Viết ngay | `POST /v1/article-jobs` | Gửi trường viết cùng `mode: "preview"`. HTTP 202 trả `job_id`. |
| Tra cứu yêu cầu | `GET /v1/article-jobs/{job_id}` | Trả trạng thái, thời điểm và lỗi nếu có. Trạng thái `ready` cho biết có thể lấy bài. |
| Lấy bài | `GET /v1/article-jobs/{job_id}/result` | HTTP 200 trả trực tiếp mảng có một đối tượng bài viết. HTTP 202 báo còn chờ. |
| Danh sách bài | `GET /v1/articles` | Lọc bằng `from`, `to` dạng `YYYY-MM-DD`, `q`, `limit` và `cursor`. |
| Danh sách lịch | `GET /v1/schedules` | Lọc bằng `from`, `to`, `status`, `limit` và `cursor`. Mặc định lấy lịch đang chờ. |
| Sửa hoặc dời lịch | `PATCH /v1/schedules/{job_id}` | Gửi các trường cần đổi và header `If-Match: "<version>"`. HTTP 412 yêu cầu tải lại phiên bản mới. |
| Hủy lịch | `DELETE /v1/schedules/{job_id}` | HTTP 204 xác nhận hủy hoặc đã hủy từ trước. |
| Viết lại | `POST /v1/articles/{article_id}/rewrites` | Mã yêu cầu mới, có thể gửi `instructions`. Kế thừa model của bài gốc; key cá nhân gửi `base_url` và `api_key`, luôn dùng OpenAI Compatible. |
| Lấy model khả dụng | `GET /v1/models` | Trả `{ "key_mode": "service", "data": [{ "provider": "openai", "model": "gpt-4.1", "display_name": "GPT-4.1" }] }`. `key_mode` lấy từ khách hàng sở hữu site token hiện tại. Với key riêng, website thấy các model đang bật của nhà cung cấp đang bật. Với key dịch vụ, danh sách còn lọc theo gói khách và key dịch vụ đã cấu hình. Với Credit, chọn dòng đầu tiên có `through >= length` trong `data[].credit_holds`. Dùng `amount` làm `expected_quota.credit_hold`, kèm `mode: "credits"` và `credit_value_vnd`. Trường `credit_hold` trên model áp dụng cho độ dài mặc định 1.200 từ hoặc giới hạn gói nếu thấp hơn. |
| Xem hạn mức | `GET /v1/usage` | Trả gói, số bài hoặc Credit đã dùng, đang giữ và còn lại theo kỳ. Có thể chọn `date=YYYY-MM-DD`. |

Các danh sách trả `{ data, next_cursor }`. Giữ nguyên bộ lọc và gửi `next_cursor` làm `cursor` để lấy trang kế tiếp. Lịch đang viết hoặc đã kết thúc trả HTTP 409 khi yêu cầu sửa hoặc hủy. Dời lịch giữ nguyên mã công việc và chuyển lượt giữ sang kỳ mới. Nếu kỳ mới hết lượt, HTTP 429 và giờ hẹn cũ vẫn còn hiệu lực.

Khi ngừng cung cấp model hoặc tắt nhà cung cấp, yêu cầu viết mới, viết lại và đổi lịch sang model đó sẽ bị từ chối. Lịch đã nhận vẫn chạy bằng nhà cung cấp đã lưu. Nếu gói còn cho phép, bạn có thể dời lịch đó với cùng model.

Mẫu dữ liệu tạo lịch cho khách dùng gói dịch vụ

```json
{
  "model": "gpt-4.1",
  "keyword": "cách chọn máy lọc nước",
  "tone": "thân thiện",
  "style": "hướng dẫn từng bước",
  "length": 800,
  "use_research": true,
  "scheduled_at": "2027-03-22T09:00:00+07:00"
}
```

`use_research` là tùy chọn boolean trong payload tạo yêu cầu và dời lịch. Khi tạo mới, bỏ qua trường này sẽ dùng `true`. Khi sửa hoặc dời lịch, bỏ qua trường này sẽ giữ lựa chọn hiện tại. Yêu cầu viết lại kế thừa lựa chọn của bài nguồn.

Với key riêng, website cấu hình **Base URL, API key, Model** trong quản trị Laravel. Backend gửi `base_url`, `api_key` và `model`; CRM luôn dùng chuẩn **OpenAI Compatible**, không cần tạo provider/model trong CRM. Base URL HTTPS công khai dài tối đa 500 ký tự, ví dụ `https://api.example.com/v1`, không có tài khoản/query/fragment và không thêm `/chat/completions`. Model là mã API thực tế của nhà cung cấp. Trường `keyAI` cũ vẫn được hỗ trợ thay `api_key`, nhưng yêu cầu mới vẫn cần Base URL. Kết nối gửi qua API website chỉ dùng theo từng yêu cầu và không tính chi phí dịch vụ. Tài khoản cá nhân có thể lưu riêng một kết nối trong CRM. API máy chủ của website không có quyền đọc hoặc dùng key đã lưu trong CRM. Widget đã được chính khách cấp quyền có thể yêu cầu viết bằng model đã chọn, xem [hướng dẫn widget cá nhân](#viết-bằng-widget-trên-website-cá-nhân). Để worker chạy bất đồng bộ và theo lịch, endpoint và key được mã hóa cùng nhau trong `jobs.encrypted_key` cho đến khi job kết thúc hoặc bị hủy. Sửa lịch giữ kết nối cũ nếu không gửi thay đổi; đổi Base URL phải nhập lại key. Job cũ đã xếp hàng trước nâng cấp vẫn được worker xử lý theo cấu hình cũ.

Với key dịch vụ, đặt đơn giá theo **VND trên một triệu token** và chọn mốc hiệu lực trong CRM. Dịch vụ giữ đơn giá VND đã nhập và dùng tỷ giá trong **Cài đặt** tại thời điểm lưu để quy đổi sang USD phục vụ tính chi phí; các phiên bản giá cũ giữ nguyên tỷ giá đã ghi. Giá đồng bộ từ nhà cung cấp được quy đổi theo tỷ giá đang cấu hình. Khi xAI trả chi phí theo request, dịch vụ ghi nhận chi phí đó. Khi thiếu dữ liệu tính phí, chi phí chưa xác định. Riêng gói Credit cần bảng giá trước khi đặt lịch và có quy trình đối soát trong lịch sử hạn mức.

```json
[
  {
    "Title": "Cách chọn máy lọc nước",
    "SeoTitle": "Cách chọn máy lọc nước phù hợp với nguồn nước gia đình",
    "Content": "<p>Xác định nguồn nước và nhu cầu sử dụng.</p>",
    "Slug": "cach-chon-may-loc-nuoc",
    "Desc": "Các bước để chọn máy lọc nước.",
    "Description": "Hướng dẫn chọn máy lọc nước theo nhu cầu.",
    "Keywords": ["máy lọc nước", "chọn máy lọc nước"]
  }
]
```

## Nhận webhook trong Laravel

CRM gửi webhook cho bài theo lịch. Với yêu cầu xem trước, lấy bài qua endpoint kết quả. Khai báo route POST nhận webhook từ Node.js. Đọc nội dung nguyên gốc qua `$request->getContent()` trước khi giải mã JSON. Xác nhận chữ ký bằng khóa webhook của đúng website.

```php
$raw = $request->getContent();
$timestamp = (string) $request->header('X-Timestamp');
abort_unless(ctype_digit($timestamp) && abs(time() - (int) $timestamp) <= 300, 401);

$event = (string) $request->header('X-Article-Event');
$eventId = (string) $request->header('X-Event-Id');
$jobId = (string) $request->header('X-Job-Id');
$requestId = (string) $request->header('X-Client-Request-Id');
$signingMessage = implode("\n", [$timestamp, $event, $eventId, $jobId, $requestId, $raw]);
$expected = 'sha256=' . hash_hmac('sha256', $signingMessage, $webhookSecret);
abort_unless(hash_equals($expected, (string) $request->header('X-Signature')), 401);

$body = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
```

Với `article.ready`, body là mảng bài viết. Sau khi xác minh chữ ký, xử lý theo nguồn lịch.

- Với lịch do website tạo, dùng `X-Client-Request-Id` để tìm yêu cầu Laravel đã ghi. Trong một giao dịch, khóa bản ghi yêu cầu, kiểm tra `X-Job-Id`, lưu bản nháp và mã bài.
- Với lịch đăng do khách tạo trong CRM, website có thể chưa có bản ghi yêu cầu. Dùng `X-Job-Id` làm khóa duy nhất cho từng website. Bài nhận được có thêm `PublishAt` ở trong đối tượng bài, ví dụ `$body[0]['PublishAt']` có giá trị `2027-03-22T02:00:00.000Z` cho lịch 9h sáng giờ Việt Nam. Trường này nằm trong nội dung đã ký. Chỉ xuất bản khi website cho phép, đã tới thời điểm này và đáp ứng các điều kiện biên tập tại website. Nếu thiếu trường này hoặc chưa cho phép tự đăng, lưu bản nháp. Khi gửi lại cùng mã công việc, trả về mã bài đã lưu để tránh đăng trùng.

Sau khi giao dịch lưu thành công, trả HTTP 2xx với JSON sau.

```json
{"success": true, "id_post": 123}
```

`success` phải đúng boolean `true`. `id_post` là số nguyên dương an toàn trong JavaScript, hoặc chuỗi ID không rỗng tối đa 160 ký tự không có ký tự điều khiển. Với ID số lớn, trả chuỗi để không mất độ chính xác. CRM ghi lại `id_post` và thời điểm xác nhận trong lần giao và lịch sử từng lần thử; giao diện **Giao bài** hiển thị các thông tin này. HTTP 2xx đơn thuần, HTML, JSON sai, `success:false` hoặc thiếu ID đều chưa được coi là giao thành công. CRM chỉ đọc phản hồi tối đa 64 KiB trong thời hạn webhook; không lưu toàn bộ body phản hồi.

Nếu Laravel chưa xác nhận hợp lệ hoặc lỗi kết nối/HTTP, CRM gửi lại tối đa **3 lần sau lần đầu** (tổng cộng 4 lần). Khoảng chờ cố định mặc định **5 phút**, chỉnh tại **Cài đặt → Khoảng chờ gửi lại (phút)** từ 1 đến 1.440 phút; giá trị mặc định môi trường là `WEBHOOK_RETRY_MINUTES=5`. Thay đổi áp dụng khi worker xử lý lần tiếp theo, không dời lại thời điểm các lượt đã được lên lịch. Sau lần thứ tư vẫn không có xác nhận, trạng thái giao là lỗi và có thể gửi lại thủ công. Lỗi cấu hình URL/địa chỉ mạng không được phép hoặc khóa ký không hợp lệ cần sửa cấu hình trước, không tự gửi lặp. Bài đã viết và chi phí AI không bị thay đổi bởi việc thử giao lại.

Webhook có thể được gửi lại nếu Laravel đã lưu nhưng CRM không nhận được phản hồi hoặc tiến trình bị ngắt. Giữ `X-Event-Id`/`X-Job-Id` làm khóa chống tạo trùng: nếu đã lưu bài cho sự kiện/yêu cầu đó, trả lại **cùng** `id_post` với `success:true`, giữ nội dung biên tập viên. Chỉ trả xác nhận sau khi lưu thành công; không tạo bài mới mỗi lần retry.

Với `article.failed`, body chứa `{ "error": { "code": "...", "message": "..." } }`. Lưu trạng thái lỗi trên lịch và trả HTTP 2xx sau khi đã lưu; sự kiện này không yêu cầu `id_post`. Cài đặt **Số lần báo lỗi tối đa** chỉ áp dụng sự kiện `article.failed`.

## Gắn widget vào trang biên tập

Trang biên tập tải script từ CRM bằng URL đã ký, sau đó gọi CRM trực tiếp để lấy model, tạo yêu cầu viết và xem kết quả. CRM xử lý bằng cùng worker với **Viết bài ngay** trong mục **Yêu cầu viết**. Lấy đoạn nhúng trong tab **Hướng dẫn tích hợp** hoặc **Widget viết bài** của website.

Bộ [Laravel dạng chép file](integrations/laravel-upload/README.md) dùng kết nối trong `config/crm-ai.php` và AIConfig tại `resources/views/admin/layouts/js.blade.php`. Mỗi website điều chỉnh mapping theo form của mình, gồm hỗ trợ CKEditor, trường đa ngôn ngữ và tùy chọn `customStyle`, `customClass` cho nút viết bài. CRM sinh đoạn hướng dẫn JS từ chính file mẫu khi build.

Ví dụ cấu hình cho form có bản gốc tiếng Việt và bản dịch tiếng Nhật. Đặt khối này ở đầu script mẫu của bộ Laravel và chỉnh các selector theo HTML thực tế.

```js
const AIConfig = {
  mount: '#news-ai-writer',
  form: '#news-main-form',
  customStyle: false,
  customClass: '',
  languages: { source: 'vi', targets: ['ja'] },
  fields: {
    Title: '[name="name[$lang]"]',
    SeoTitle: '[name="seo[title][$lang]"]',
    Content: '[name="content[$lang]"]',
    Desc: '[name="desc[$lang]"]',
    Slug: '[name="slug[$lang]"]',
    Description: '[name="seo[description][$lang]"]',
    Keywords: '[name="seo[keywords][$lang]"]',
    FocusKeyword: '[name="seo[focus_keyword][$lang]"]',
  },
};
```

Widget thay `$lang` bằng mã ngôn ngữ của từng bản, ví dụ `name[vi]` và `name[ja]`. Giữ các khóa trong `fields` và đổi selector bên phải khi form dùng tên khác. Nếu form dùng `ten[vi]`, `noidung[vi]` và `mota[vi]`, đặt `Title`, `Content` và `Desc` lần lượt thành `'[name="ten[$lang]"]'`, `'[name="noidung[$lang]"]'` và `'[name="mota[$lang]"]'`. Mỗi selector đã khai báo phải khớp đúng một trường trong form. `Desc` là mô tả ngắn, `Description` là mô tả SEO. Widget điền `Keywords` từ danh sách từ khóa liên quan của từng bản. `FocusKeyword` của bản gốc giữ từ khóa đã nhập; bản dịch mới dùng từ khóa chính đã chuyển ngữ trong kết quả, độc lập với thứ tự `Keywords`. API status khi hoàn tất trả `keyword` theo ngôn ngữ kết quả; dữ liệu yêu cầu gốc vẫn được giữ.

Form một ngôn ngữ có thể dùng `targets: []` và selector cố định như `[name="name"]`. Với mapping tự động, `Slug: '[name="slug"]'` chỉ điền slug chung từ bản gốc. Nếu các trang Laravel dùng chung layout, có thể truyền `aiFields` khi include `crm-ai.writer` để thay mapping của từng trang. Widget hỗ trợ `fieldsByLocale` khi một ngôn ngữ cần mapping riêng. [Cấu hình fields và ngôn ngữ](integrations/laravel-upload/README.md#fields-và-ngôn-ngữ)

Với ứng dụng chọn dùng package Composer [nodeservice/laravel-crm-ai](packages/laravel-crm-ai/README.md), có thể cài package và dùng component hoặc đoạn Blade dưới đây cho mapping riêng. Đây là cách tích hợp Composer tùy chọn; bộ chép file dùng hướng dẫn ở liên kết phía trên. Các giá trị AI nhận `null` khi chưa cấu hình key riêng.

```blade
@php($crmAi = app(\NodeService\CrmAi\CrmAi::class))
@if ($widgetScript = $crmAi->scriptUrl())
@php($credentials = $crmAi->mountCredentials())
<div id="ai-tools"></div>
<script src="{{ $widgetScript }}" data-authorize-url="{{ route('crm-ai.authorize') }}"></script>
<script>
(() => {
  const config = {
    mount: '#ai-tools',
    form: '#article-form',
    base_url: @json($credentials['base_url']),
    api_key: @json($credentials['api_key']),
    model: @json($credentials['model']),
    fields: {
      Title: '[name="title"]',
      Content: '[name="body"]',
      Slug: '[name="slug"]',
      Desc: '[name="summary"]',
      Description: '[name="seo_description"]',
      Keywords: '[name="keywords"]',
      FocusKeyword: '[name="focus_keyword"]'
    }
  };
  window.AIWriter?.mount(config);
})();
</script>
@endif
```

Website có hạn mức được chọn model CRM cấp. Khi cấu hình đủ **Base URL**, **API key** và **Model** trong setting website, người viết có thể chọn **Dùng key riêng**. Lượt dùng key riêng kết nối theo chuẩn OpenAI Compatible và không trừ hạn mức hay tính chi phí CRM. Website chỉ được dùng key riêng luôn lấy model từ setting.

Backend website giữ site token và khóa ký riêng, tạo URL script đã ký và cấp chữ ký cho từng yêu cầu viết của widget. Key AI lưu trên website được truyền vào `AIWriter.mount` trên trang biên tập có xác thực. Với key do khách cấp quyền từ CRM, widget chỉ gửi mã quyền và model. Để giữ key hoàn toàn tại CRM, để trống các ô kết nối AI riêng trên website. [Hướng dẫn tích hợp Laravel](docs/laravel-widget.md)

Sau khi nhận bản xem trước, biên tập viên có thể **Áp dụng** bản gốc hoặc chọn **Dịch sang các ngôn ngữ khác** rồi áp dụng tất cả một lần. Mỗi bản dịch là một yêu cầu riêng. Bản dịch thành công tính một lượt khi dùng key dịch vụ. Worker dịch từ bản xem trước, giữ URL đích trong nội dung, dịch phần chữ của liên kết và bỏ qua bước nghiên cứu, dàn ý và chỉnh SEO tự động. CRM hiển thị bản gốc và các bản dịch trong **Yêu cầu viết → Nhóm theo bài gốc**. Sau khi áp dụng, biên tập viên lưu bài bằng chức năng của website. [Quy trình đa ngôn ngữ](docs/multilingual.md) · [Quản lý nhóm bài](docs/article-groups.md) · [Đồng bộ bộ chấm SEO](docs/laravel-seo.md)

### Slug của bản dịch

Khi tạo bản dịch sang ngôn ngữ dùng hệ chữ ngoài Latin, CRM yêu cầu AI phiên âm một cụm ngắn từ tiêu đề đã dịch theo cách đọc của ngôn ngữ đích. Slug kết quả viết thường, có tối đa 75 ký tự và chỉ gồm `a-z`, `0-9` và dấu gạch ngang. Tiêu đề, nội dung và metadata khác vẫn dùng ngôn ngữ đích. [Prompt và xử lý slug của worker](src/worker/provider.ts)

Nếu slug AI trả về không dùng được sau khi chuẩn hóa, CRM thử tạo slug ASCII từ tiêu đề bản dịch rồi đến tiêu đề bản gốc. Nếu cả hai tiêu đề đều không tạo được slug hợp lệ, CRM dùng một mã ổn định dạng `article-<mã>` để giữ bản dịch.

Ví dụ slug cho các bản dịch của bài **Cách pha cà phê Việt Nam**.

| Ngôn ngữ | Tiêu đề | Slug phiên âm mẫu |
| --- | --- | --- |
| Nhật (`ja`) | ベトナムコーヒーの淹れ方 | `betonamu-kohi-no-irekata` |
| Hàn (`ko`) | 베트남 커피 내리는 법 | `beteunam-keopi-naerineun-beop` |
| Trung giản thể (`zh`) | 如何冲泡越南咖啡 | `ruhe-chongpao-yuenan-kafei` |
| Lào (`lo`) | ວິທີຊົງກາເຟຫວຽດນາມ | `vithi-song-kafe-viat-nam` |
| Khmer (`km`) | របៀបឆុងកាហ្វេវៀតណាម | `robiep-chhong-kafe-viet-nam` |
| Nga (`ru`) | Как приготовить вьетнамский кофе | `kak-prigotovit-vyetnamskiy-kofe` |

Với `Slug: '[name="slug[$lang]"]'`, widget điền slug vào từng ô như `slug[ja]`. Website quyết định cấu trúc đường dẫn, chẳng hạn `/ja/betonamu-kohi-no-irekata`, và xử lý slug trùng khi lưu. Cách phiên âm thực tế có thể khác giữa các model.

### Xem widget cục bộ với dữ liệu CRM thật

Triển khai CRM và demo thành hai link Vercel riêng: xem [hướng dẫn Vercel](docs/vercel.md).

Chạy CRM/API và worker bằng `npm start` (hoặc các tiến trình riêng như phần đầu), rồi mở terminal khác trong cùng dự án:

```sh
npm run dev:widget
```

Trang xem thử chạy tại `http://127.0.0.1:3220`, dùng `.env` hiện có và website trong MongoDB. Đặt `WIDGET_SITE_ID` theo ID của website dùng hạn mức dịch vụ trước khi chạy. Adapter cục bộ tạo job thật, gọi nhà cung cấp AI và dùng hạn mức của website. Để thử chữ ký và key riêng trên trang biên tập, xem [hướng dẫn kiểm tra tích hợp trên website](docs/laravel-widget.md#kiểm-tra-tích-hợp-trên-website).

`dev:widget` tự build widget và CKEditor 5 được phục vụ cục bộ cho demo. Demo cấu hình `languages: { source: 'vi', targets: ['en'] }`: viết bản gốc tiếng Việt, xem trước rồi bấm **Dịch sang các ngôn ngữ khác** để tạo bản tiếng Anh. **Áp dụng** điền các bản đã hoàn tất vào hai tab **Tiếng Việt / English**, mỗi tab có đủ tiêu đề, slug, CKEditor và trường SEO. Nếu chỉ áp dụng bản gốc, các trường tiếng Anh giữ nguyên. Ô **Nội dung HTML** hỗ trợ soạn trực quan và nút **Nguồn** để sửa HTML. Widget dùng `Content.getValue`/`Content.setValue` để đọc/ghi đúng CKEditor theo `$lang`, đồng thời đồng bộ textarea `name="body[vi]"` và `name="body[en]"` của form. CKEditor chỉ thuộc demo, không được thêm vào bundle widget nhúng trên website.

Các worker dùng cùng MongoDB database sẽ cùng lấy việc từ một hàng đợi. Khi thử bản build local cạnh môi trường khác, dùng `MONGODB_DATABASE` riêng cho cả CRM/worker và widget preview để tránh worker cũ nhận bài. Nếu chủ ý chạy chung database, mọi worker cần cùng phiên bản và `ENCRYPTION_KEY`; chỉ khởi động lại API không cập nhật các worker bên ngoài.

CRM/API khởi tạo một giá trị kiểm tra mã hóa dùng chung trong `service_security` và xác thực lại mỗi lần khởi động. Worker và widget preview phải dùng đúng `ENCRYPTION_KEY` đó; sai khóa sẽ dừng trước khi nhận việc. Với database mới hoặc khi nâng cấp lần đầu, khởi động vai trò `api`/`all` trước rồi mới chạy worker. Không xóa giá trị kiểm tra hoặc tạo lại `ENCRYPTION_KEY` để bỏ qua lỗi: cần khôi phục khóa gốc, đồng bộ và khởi động lại **tất cả** tiến trình. Các worker phiên bản cũ chưa có kiểm tra này vẫn phải dừng/nâng cấp. Giá trị kiểm tra mới không khôi phục được API key đã mã hóa bằng một khóa khác trước đó; CRM hiển thị rõ key không đọc được để quản trị viên xử lý.

API từ chối nhận yêu cầu dùng key dịch vụ không giải mã được trước khi giữ quota. Nếu key thay đổi sau khi đã nhận bài, worker giữ job ở hàng đợi với mã `AI_KEY_UNREADABLE`, thử lại sau 60 giây và không tăng số lần thất bại hoặc xóa key riêng/quota. Sau khi sửa đúng cấu hình, job tiếp tục; quản trị viên có thể hủy job đang chờ theo cách thông thường. Lỗi xác thực do nhà cung cấp trả về vẫn được xử lý riêng.

## Kiểm thử

```sh
npm run typecheck
npm run build
npx playwright install chromium --only-shell
npm test
```

Kiểm thử thường dùng dữ liệu MongoDB giả lập, phản hồi AI giả lập và trình duyệt Chromium. Bộ kiểm thử phân quyền và tài khoản cá nhân có thêm kiểm tra trên MongoDB thật, bật bằng `CRM_TEST_MONGODB_URI` trỏ tới replica set hoặc cluster dành cho kiểm thử. Chạy `node --env-file-if-exists=.env --import tsx --test test/partners.test.ts test/crm-personal-ui.test.ts` khi biến này đã được đặt trong môi trường. Bộ kiểm thử tạo database tạm `crm_partner_test_*`, `crm_personal_test_*` cùng database đối tác tương ứng và dọn chúng sau khi chạy, không gọi dịch vụ AI hay gửi email thật. Các kiểm tra còn lại xác nhận đăng nhập/OTP, thu hồi phiên, chuyển nhóm trên trình duyệt, cách ly sự kiện và vòng đời worker.




