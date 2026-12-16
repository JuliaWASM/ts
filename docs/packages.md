# REPL package versions

For Julia 1.14.0-beta2, release `2026.12.16-rc1`, the image manifest lists 35 entries and the Plots manifest lists 173. The table combines them by name (179 distinct names). [Standard library projects](#standard-library-projects) are listed separately below. A dash means that manifest has no entry. Versions include indirect dependencies, standard libraries recorded in the manifests and binary wrappers. A listing alone does not guarantee that a native library works in WebAssembly.

[Build and distribution details](distributions.md) · [REPL descriptor](../distributions/julia-repl/distribution.json)

- `/depot/environments/image` manifest SHA-256 `45148cb0078d90a1ed3bbb29e2af3f15f41d761cc01495e6280ffa554e5fe719`
- `/opt/plots/environments/plots` manifest SHA-256 `04cad7a00386157bc09a925d6dd3c29b5317a247d88285ddb230c1febc47317d`

| Package | Image | Plots |
| --- | --- | --- |
| `AliasTables` | — | 1.1.3 |
| `ArgTools` | — | 1.2.0 |
| `Artifacts` | 1.11.0 | 1.11.0 |
| `Base64` | 1.11.0 | 1.11.0 |
| `Bzip2_jll` | — | 1.0.9+0 |
| `Cairo_jll` | — | 1.18.8+1 |
| `CodeTracking` | 3.0.2 | — |
| `Colors` | — | 0.13.4 |
| `ColorSchemes` | — | 3.32.0 |
| `ColorTypes` | — | 0.12.5 |
| `ColorVectorSpace` | — | 0.11.3 |
| `Compiler` | 0.1.1 | — |
| `CompilerSupportLibraries_jll` | 1.5.8+0 | 1.5.8+0 |
| `Contour` | — | 0.6.3 |
| `CRC32c` | 1.11.0 | — |
| `DataAPI` | — | 1.16.0 |
| `DataStructures` | — | 0.19.7 |
| `Dates` | 1.11.0 | 1.11.0 |
| `Dbus_jll` | — | 1.16.2+0 |
| `DelimitedFiles` | — | 1.9.1 |
| `DocStringExtensions` | — | 0.9.5 |
| `Downloads` | — | 1.7.0 |
| `EpollShim_jll` | — | 0.0.20230411+1 |
| `eudev_jll` | — | 3.2.14+0 |
| `Expat_jll` | — | 2.10.0+0 |
| `FFMPEG` | — | 0.4.6 |
| `FFMPEG_jll` | — | 9.0.2+0 |
| `FileWatching` | 1.11.0 | 1.11.0 |
| `FixedPointNumbers` | — | 0.8.6 |
| `Fontconfig_jll` | — | 2.18.4+0 |
| `Format` | — | 1.3.7 |
| `FreeType2_jll` | — | 2.15.0+0 |
| `FriBidi_jll` | — | 1.0.19+0 |
| `fzf_jll` | — | 0.61.1+0 |
| `GettextRuntime_jll` | — | 0.22.4+0 |
| `Ghostscript_jll` | — | 9.55.1+0 |
| `GLFW_jll` | — | 3.5.1+0 |
| `Glib_jll` | — | 2.90.1+0 |
| `GR` | — | 0.73.27 |
| `GR_jll` | — | 0.73.27+0 |
| `Graphite2_jll` | — | 1.3.16+0 |
| `HarfBuzz_jll` | — | 100.15001.0+0 |
| `InteractiveUtils` | 1.11.0 | 1.11.0 |
| `IrrationalConstants` | — | 0.2.7 |
| `JLFzf` | — | 0.1.11 |
| `JLLWrappers` | — | 1.8.0 |
| `JpegTurbo_jll` | — | 3.2.1+0 |
| `JSON` | — | 1.13.4 |
| `JuliaInterpreter` | 0.12.4 | — |
| `JuliaSyntaxHighlighting` | 1.13.0 | 1.13.0 |
| `LAME_jll` | — | 3.100.3+0 |
| `Latexify` | — | 0.16.12 |
| `LaTeXStrings` | — | 1.4.1 |
| `LazyJLLWrappers` | — | 1.2.7 |
| `LERC_jll` | — | 4.3.0+0 |
| `libaom_jll` | — | 3.15.3+0 |
| `libass_jll` | — | 0.17.5+0 |
| `libblastrampoline_jll` | — | 5.16.0+0 |
| `LibCURL` | — | 1.0.0 |
| `LibCURL_jll` | — | 8.24.0+0 |
| `libdecor_jll` | — | 0.2.2+0 |
| `Libdl` | 1.11.0 | 1.11.0 |
| `libdrm_jll` | — | 2.4.134+0 |
| `libevdev_jll` | — | 1.13.4+0 |
| `libfdk_aac_jll` | — | 2.0.4+0 |
| `Libffi_jll` | — | 3.4.7+0 |
| `LibGit2` | 1.11.0 | 1.11.0 |
| `LibGit2_jll` | 1.9.7+0 | 1.9.7+0 |
| `Libglvnd_jll` | — | 1.7.1+1 |
| `Libiconv_jll` | — | 1.18.1 |
| `libinput_jll` | — | 1.28.1+0 |
| `Libmount_jll` | — | 2.42.4+0 |
| `libpicosat_jll` | — | 965.0.3+0 |
| `libpng_jll` | — | 1.6.59+1 |
| `LibSSH2_jll` | 1.11.104+0 | 1.11.104+0 |
| `Libtiff_jll` | — | 4.7.3+0 |
| `Libuuid_jll` | — | 2.42.4+0 |
| `libva_jll` | — | 2.24.1+0 |
| `libvorbis_jll` | — | 1.3.8+0 |
| `LinearAlgebra` | — | 1.14.0 |
| `LLVMOpenMP_jll` | — | 23.1.1+0 |
| `LogExpFunctions` | — | 0.3.29 |
| `Logging` | — | 1.11.0 |
| `LoweredCodeUtils` | 3.10.3 | — |
| `MacroTools` | — | 0.5.16 |
| `Markdown` | 1.11.0 | 1.11.0 |
| `Measures` | — | 0.3.3 |
| `Missings` | — | 1.2.1 |
| `Mmap` | — | 1.11.0 |
| `MozillaCACerts_jll` | — | 2026.12.03 |
| `mtdev_jll` | — | 1.1.7+0 |
| `NaNMath` | — | 1.1.5 |
| `NetworkOptions` | 1.3.0 | 1.3.0 |
| `nghttp2_jll` | — | 1.70.0+0 |
| `Ogg_jll` | — | 1.3.6+0 |
| `OpenBLAS_jll` | — | 0.3.34+1 |
| `OpenLibm_jll` | — | 0.8.8+0 |
| `OpenSSL_jll` | 3.5.10+0 | 3.5.10+0 |
| `Opus_jll` | — | 1.6.1+0 |
| `OrderedCollections` | 2.0.3 | 1.8.2 |
| `p7zip_jll` | — | 17.8.5+0 |
| `Pango_jll` | — | 1.58.2+0 |
| `Parsers` | — | 2.8.11 |
| `PCRE2_jll` | 10.49.1+0 | 10.49.1+0 |
| `Pixman_jll` | — | 0.46.4+0 |
| `Pkg` | — | 1.14.0 |
| `Plots` | — | 1.41.10 |
| `PlotThemes` | — | 3.3.0 |
| `PlotUtils` | — | 1.5.1 |
| `PrecompileTools` | 1.4.0 | 1.4.0 |
| `Preferences` | 1.6.1 | 1.6.1 |
| `Printf` | 1.11.0 | 1.11.0 |
| `PtrArrays` | — | 1.4.0 |
| `Qt6Base_jll` | — | 6.10.2+2 |
| `Qt6Declarative_jll` | — | 6.10.2+2 |
| `Qt6ShaderTools_jll` | — | 6.10.2+1 |
| `Qt6Svg_jll` | — | 6.10.2+0 |
| `Qt6Wayland_jll` | — | 6.10.2+1 |
| `Random` | 1.11.0 | 1.11.0 |
| `RecipesBase` | — | 1.4.0 |
| `RecipesPipeline` | — | 0.6.12 |
| `Reexport` | — | 1.2.2 |
| `RelocatableFolders` | — | 1.0.1 |
| `REPL` | 1.11.0 | 1.11.0 |
| `Requires` | — | 1.3.1 |
| `Revise` | 3.18.0 | — |
| `Scratch` | — | 1.3.0 |
| `Serialization` | 1.11.0 | 1.11.0 |
| `SHA` | 1.13.0 | 1.13.0 |
| `Showoff` | — | 1.1.1 |
| `Sockets` | 1.11.0 | 1.11.0 |
| `SortingAlgorithms` | — | 1.2.3 |
| `SparseArrays` | — | 1.14.0 |
| `Statistics` | — | 1.11.5 |
| `StatsAPI` | — | 1.8.0 |
| `StatsBase` | — | 0.34.13 |
| `StructUtils` | — | 2.12.1 |
| `StyledStrings` | 1.13.0 | 1.13.0 |
| `SuiteSparse_jll` | — | 7.14.0+1 |
| `Tar` | — | 1.10.0 |
| `TensorCore` | — | 0.1.1 |
| `Test` | — | 1.11.0 |
| `TOML` | 1.0.3 | 1.0.3 |
| `Unicode` | 1.11.0 | 1.11.0 |
| `UnicodeFun` | — | 0.4.1 |
| `Unzip` | — | 0.2.0 |
| `UUIDs` | 1.11.0 | 1.11.0 |
| `Vulkan_Loader_jll` | — | 1.3.243+0 |
| `Wayland_jll` | — | 1.24.0+0 |
| `x264_jll` | — | 10164.0.1+0 |
| `x265_jll` | — | 4.1.0+0 |
| `xkbcommon_jll` | — | 1.13.0+0 |
| `Xorg_libICE_jll` | — | 1.1.2+0 |
| `Xorg_libpciaccess_jll` | — | 0.19.0+0 |
| `Xorg_libSM_jll` | — | 1.2.6+0 |
| `Xorg_libX11_jll` | — | 1.8.14+0 |
| `Xorg_libXau_jll` | — | 1.0.13+0 |
| `Xorg_libxcb_jll` | — | 1.17.1+0 |
| `Xorg_libXcursor_jll` | — | 1.2.4+0 |
| `Xorg_libXdmcp_jll` | — | 1.1.6+0 |
| `Xorg_libXext_jll` | — | 1.3.8+0 |
| `Xorg_libXfixes_jll` | — | 6.0.2+0 |
| `Xorg_libXi_jll` | — | 1.8.5+0 |
| `Xorg_libXinerama_jll` | — | 1.1.7+0 |
| `Xorg_libxkbfile_jll` | — | 1.2.0+0 |
| `Xorg_libXrandr_jll` | — | 1.5.6+0 |
| `Xorg_libXrender_jll` | — | 0.9.13+0 |
| `Xorg_xcb_util_cursor_jll` | — | 0.1.6+0 |
| `Xorg_xcb_util_image_jll` | — | 0.4.1+0 |
| `Xorg_xcb_util_jll` | — | 0.4.1+0 |
| `Xorg_xcb_util_keysyms_jll` | — | 0.4.1+0 |
| `Xorg_xcb_util_renderutil_jll` | — | 0.3.10+0 |
| `Xorg_xcb_util_wm_jll` | — | 0.4.2+0 |
| `Xorg_xkbcomp_jll` | — | 1.5.0+0 |
| `Xorg_xkeyboard_config_jll` | — | 2.48.0+0 |
| `Xorg_xtrans_jll` | — | 1.6.0+0 |
| `XZ_jll` | — | 5.8.4+0 |
| `Zlib_jll` | 1.3.2+0 | 1.3.2+0 |
| `Zstd_jll` | — | 1.6.0+1 |

## Standard library projects

The guest filesystem includes the following 63 top-level projects, including bundled library wrappers. The versions come from their `Project.toml` files. SuiteSparse is listed as bundled. Files on disk, modules loaded into the image and entries in a package manifest are different inventories.

| Project | Version |
| --- | --- |
| `ArgTools` | 1.2.0 |
| `Artifacts` | 1.11.0 |
| `Base64` | 1.11.0 |
| `CRC32c` | 1.11.0 |
| `CompilerSupportLibraries_jll` | 1.5.8+0 |
| `Dates` | 1.11.0 |
| `DelimitedFiles` | 1.9.1 |
| `Distributed` | 1.11.0 |
| `Downloads` | 1.7.0 |
| `FileWatching` | 1.11.0 |
| `Future` | 1.11.0 |
| `GMP_jll` | 6.3.0+5 |
| `InteractiveUtils` | 1.11.0 |
| `JuliaSyntaxHighlighting` | 1.13.0 |
| `LLD_jll` | 23.1.4+3 |
| `LLVMLibUnwind_jll` | 19.1.4+1 |
| `LazyArtifacts` | 1.11.0 |
| `LibCURL` | 1.0.0 |
| `LibCURL_jll` | 8.24.0+0 |
| `LibGit2` | 1.11.0 |
| `LibGit2_jll` | 1.9.7+0 |
| `LibSSH2_jll` | 1.11.104+0 |
| `LibUV_jll` | 2.0.1+24 |
| `LibUnwind_jll` | 1.8.3+1 |
| `Libdl` | 1.11.0 |
| `LinearAlgebra` | 1.14.0 |
| `Logging` | 1.11.0 |
| `MPFR_jll` | 4.2.2+2 |
| `Markdown` | 1.11.0 |
| `Mmap` | 1.11.0 |
| `MozillaCACerts_jll` | 2026.12.03 |
| `NetworkOptions` | 1.3.0 |
| `OpenBLAS_jll` | 0.3.34+1 |
| `OpenLibm_jll` | 0.8.8+0 |
| `OpenSSL_jll` | 3.5.10+0 |
| `PCRE2_jll` | 10.49.1+0 |
| `Pkg` | 1.14.0 |
| `Printf` | 1.11.0 |
| `Profile` | 1.11.0 |
| `REPL` | 1.11.0 |
| `Random` | 1.11.0 |
| `SHA` | 1.13.0 |
| `Serialization` | 1.11.0 |
| `SharedArrays` | 1.11.0 |
| `Sockets` | 1.11.0 |
| `SparseArrays` | 1.14.0 |
| `Statistics` | 1.11.5 |
| `StyledStrings` | 1.13.0 |
| `SuiteSparse` | bundled |
| `SuiteSparse_jll` | 7.14.0+1 |
| `TOML` | 1.0.3 |
| `Tar` | 1.10.0 |
| `Test` | 1.11.0 |
| `UUIDs` | 1.11.0 |
| `Unicode` | 1.11.0 |
| `Zlib_jll` | 1.3.2+0 |
| `Zstd_jll` | 1.6.0+1 |
| `dSFMT_jll` | 2.2.5+2 |
| `libLLVM_jll` | 23.1.4+3 |
| `libblastrampoline_jll` | 5.16.0+0 |
| `libpicosat_jll` | 965.0.3+0 |
| `nghttp2_jll` | 1.70.0+0 |
| `p7zip_jll` | 17.8.5+0 |
