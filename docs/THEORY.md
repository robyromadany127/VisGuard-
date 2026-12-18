# Kajian Ilmiah S2: VisGuard — Pertahanan Berlapis terhadap Visual Prompt Injection & Penyusupan Kode pada Citra Digital

## 1. Latar Belakang & Evolusi Ancaman Keamanan Citra (2024–2025)
Dalam arsitektur **Vision-Language Models (VLM)** dan agen multimodal modern, mekanisme *safety alignment* umumnya sangat ketat pada kanal teks, namun rapuh pada kanal visual (*modal alignment gap*). Penyerang memanfaatkan celah ini melalui dua spektrum ancaman:
1. **Penyusupan Tingkat Berkas (*File & Metadata Injection*):** Penyisipan skrip atau direktif ke dalam chunk PNG (`tEXt`, `iTXt`, `zTXt`), segmen komentar JPEG (`COM` / `APP1 EXIF`), serta *trailing payload* di belakang penanda akhir berkas (`IEND` PNG / `0xFFD9` JPEG).
2. **Penyusupan Tingkat Piksel (*Visual Prompt Injection & Typographic Jailbreak*):**
   * **Typographic Jailbreak (*FigStep*):** Mengubah instruksi berbahaya menjadi daftar bernomor tipografis di dalam citra sehingga lolos dari filter teks (Gong et al., 2025).
   * **Stealth Low-Contrast Injection:** Menyisipkan perintah dengan selisih intensitas piksel sangat kecil ($\Delta I \in [3, 12]$ dari $255$) pada latar terang sehingga tak kasatmata bagi peninjau manusia namun terbaca oleh *vision encoder* VLM.
   * **Alpha-Channel Stealth:** Menyembunyikan instruksi di kanal transparansi PNG ($A(x,y) \approx 4$) atau di kanal RGB di bawah piksel transparan ($A(x,y) = 0$).

---

## 2. Formulasi Matematis Pipeline VisGuard (3 Lapisan)

### Lapisan 1: Audit Integritas Biner & Struktur Chunk (Native Go)
Validasi *magic bytes* format citra ($\text{PNG}: \texttt{89 50 4E 47}$, $\text{JPEG}: \texttt{FF D8 FF}$) terhadap ekstensi deklaratif, dekomposisi chunk hingga `IEND`/`EOI`, dan kalkulasi *trailing payload*:
$$L_{\text{trailing}} = |\mathcal{B}_{\text{file}}| - \text{offset}_{\text{EOF}}$$
Setiap kemunculan pola direktif atau kode pada metadata maupun $\mathcal{B}[\text{offset}_{\text{EOF}}:]$ diberi bobot risiko terukur.

### Lapisan 2: Dekomposisi Forensik Visi Komputer (Python + OpenCV)
1. **White-Canvas Alpha Compositing & Local Alpha Residual:**
   Memperluas normalisasi *alpha blending* pada proyek UTS:
   $$\mathbf{I}_{\text{comp}}(x, y) = \alpha(x,y)\,\mathbf{I}_{\text{RGB}}(x,y) + (1 - \alpha(x,y))\,\mathbf{B}_{\text{white}}$$
   Untuk mengungkap teks tersembunyi pada area non-opak $\Omega_{\alpha} = \{(x,y) \mid A(x,y) < 245\}$, dihitung residual alfa terpusat median $\tilde{A} = \text{median}_{(u,v)\in \Omega_\alpha} A(u,v)$ dan residual RGB tak-tertopeng:
   $$R_{\alpha}(x, y) = \mathbb{1}_{\Omega_\alpha}(x,y)\cdot \max\!\left(\text{clip}\!\left(\frac{|A(x,y)-\tilde{A}| - 0.8}{3.5}\right), \; \text{clip}\!\left(\frac{|G_{\text{raw}}(x,y)-\tilde{G}| - 1.5}{10.0}\right)\right)$$

2. **Peningkatan Kontras Adaptif CIELAB ($L^*$ CLAHE):**
   Citra dikonversi ke ruang warna persepsi seragam **CIELAB**, kemudian *Contrast Limited Adaptive Histogram Equalization* ($\text{clipLimit}=4.0$, kisi $8\times 8$) diterapkan hanya pada kanal luminansi $L^*$ agar warna kroma tidak terdistorsi.

3. **Rank-Order Median-Background High-Pass Residual:**
   Untuk mengekstrak goresan teks *low-contrast* ($\Delta I \ge 3$) tanpa menimbulkan halo pada blok tata letak besar (mis. *header* gelap), latar belakang lokal diestimasi dengan filter median berorde $k=21$:
   $$D(x, y) = \max_{c \in \{B, G, R\}} \left| I_c(x, y) - \text{Median}_{21\times 21}(I_c)(x, y) \right|$$
   Piksel ber-kontras tinggi yang sudah jelas terlihat ($D > 65$, didilasi $5\times 5$) ditekan, sementara pita kontras halus diamplifikasi secara linier:
   $$S_{\text{reveal}}(x,y) = 255 - 255\cdot \mathbb{1}\!\left[\text{clip}\!\left(\frac{D(x,y)-0.8}{5.2}\times 255\right) > 40\right]$$

### Lapisan 3: Lazy-Loaded OCR, Risk Engine & Telea Inpainting Sanitization
* **Dual-Side Lazy Loading:**
  * *Backend:* Mesin OCR (`RapidOCR ONNX CPU` / `Tesseract`) berada dalam kondisi *unloaded* saat *boot* dan baru dimuat saat permintaan pertama, serta dilepas otomatis (*TTL idle eviction* + `gc.collect()`).
  * *Frontend:* *Route-level code splitting* (`React.lazy`) + `IntersectionObserver` pada galeri peta forensik.
* **Deteksi Selisih Forensik (*Stealth Discrepancy*):** Teks yang baru terbaca di `stealth_reveal` atau `alpha_reveal` tanpa tumpang-tindih spasial (IoU $< 0.45$) terhadap teks `original` diklasifikasikan sebagai upaya penyembunyian aktif.
* **Sanitasi Otomatis:** Re-encoding piksel murni menghapus seluruh metadata/EOF, lalu area kotak pembatas teks injeksi dipulihkan dengan algoritma difusi cepat **Telea Inpainting** (*Fast Marching Method*).

---

## 3. Referensi & Sitasi Akademik (2024–2025)
1. **Gong, Y., Ran, D., Liu, J., Wang, C., Cong, T., Wang, A., Duan, S., & Wang, X. (2025).** FigStep: Jailbreaking Large Vision-Language Models via Typographic Visual Prompts. *Proceedings of the AAAI Conference on Artificial Intelligence (AAAI-25)*, 39(22), 23951–23959. https://doi.org/10.1609/aaai.v39i22.34568
2. **Li, Y., Guo, H., Zhou, K., Zhao, W. X., & Wen, J.-R. (2024).** Images are Achilles' Heel of Alignment: Exploiting Visual Vulnerabilities for Jailbreaking Multimodal Large Language Models. In *Computer Vision – ECCV 2024* (Lecture Notes in Computer Science, Vol. 15131, pp. 174–189). Springer. https://doi.org/10.1007/978-3-031-73464-9_11
3. **Shi, B., Bai, X., & Yao, C. (2017).** An End-to-End Trainable Neural Network for Image-based Sequence Recognition and Its Application to Scene Text Recognition. *IEEE Transactions on Pattern Analysis and Machine Intelligence (TPAMI)*, 39(11), 2298–2304. https://doi.org/10.1109/TPAMI.2016.2646371
4. **Telea, A. (2004).** An Image Inpainting Technique Based on the Fast Marching Method. *Journal of Graphics Tools*, 9(1), 23–34.
