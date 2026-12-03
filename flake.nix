{
  description = "artifact-server dev shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
    in {
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          # uv >= 0.13.4 is required by pywrangler. uv manages Python itself.
          packages = with pkgs; [ uv nodejs_24 pnpm wrangler ];
        };
      });
    };
}
