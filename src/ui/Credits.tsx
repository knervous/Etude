import notices from '../../public/third-party-notices.txt?url'
import featured from '../featured.json'

export function Credits() {
  return (
    <details className="site-credits">
      <summary>Credits and licenses</summary>
      <div className="credit-list">
        <p>Grunewald and the Eltania Theme, compositions and original recordings by <a href={featured.composerUrl}>{featured.composer}</a>. The mark belongs to <a href="https://eltania.com/">Eltania</a>.</p>
        <p>Cover photograph by A Goddard, cropped for Étude. <a href="https://www.pexels.com/photo/high-angle-shot-of-a-piano-s-keys-7196914/">Original photo</a> · <a href="https://www.pexels.com/license/">Pexels license</a></p>
        <p>Public-domain and CC0 scores from the <a href="https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue">OpenTiles score catalog</a> and <a href="https://github.com/OpenScore/Lieder">OpenScore Lieder</a>. Chopin's works are from <a href="https://github.com/pl-wnifc/humdrum-chopin-first-editions">First Editions of Fryderyk Chopin's Music</a>, © 2017–2021 <a href="https://nifc.pl">The Fryderyk Chopin Institute</a> (<a href="https://chopinscores.org">chopinscores.org</a>), <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, converted to MEI for Étude with one first edition chosen per work. Open <strong>Score credits</strong> in the studio for each score’s source and contributors.</p>
        <p>GeneralUser GS by <a href="https://www.schristiancollins.com/generaluser.php">S. Christian Collins</a>, using the compressed SoundFont distributed by <a href="https://github.com/spessasus/SpessaSynth">SpessaSynth</a>.</p>
        <p>Concert grand: <a href="https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html">Salamander Grand Piano</a> by Alexander Holm (<a href="https://creativecommons.org/licenses/by/3.0/">CC-BY 3.0</a>), from the FreePats SoundFont, reduced and compressed for Étude.</p>
        <p>Notation by <a href="https://www.verovio.org/">Verovio</a> by RISM Digital Center and contributors. <a href="https://github.com/rism-digital/verovio/tree/version-6.4.1">Verovio 6.4.1 source</a></p>
        <p>The studio uses <a href="https://threejs.org/">three.js</a> for the keyboard and hands. Étude adapts the <a href="https://github.com/facebookresearch/MHR">Momentum Human Rig</a> by Meta Platforms, Inc. (<a href="https://www.apache.org/licenses/LICENSE-2.0">Apache License 2.0</a>) with a custom rig.</p>
        <p>Skin texture detail from <a href="https://commons.wikimedia.org/wiki/File:Human_skin_close-up.jpg">Human skin close-up</a> by Montavius Howard (TongCreator), <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>.</p>
        {import.meta.env.DEV && <p>Local Cmajor Piano example by <a href="https://cmajor.dev/docs/Examples/Piano/">Cmajor Software Ltd</a>, with samples recorded by Philip Meehan. <a href="https://github.com/cmajor-lang/cmajor/blob/main/LICENSE.md">Cmajor licensing</a></p>}
        {import.meta.env.DEV && <p>Local WebCLAP plugins: <a href="https://github.com/peterc/coopiano">coopiano</a> by Peter Cooper and <a href="https://github.com/Signalsmith-Audio/basics">Signalsmith Basics</a> by Geraint Luff, built with the <a href="https://github.com/andremichelle/open-webclap">open-webclap</a> ports by André Michelle, whose test host Étude's CLAP host is adapted from; and <a href="https://www.airwindows.com">Airwindows</a> effects by Chris Johnson, through <a href="https://github.com/baconpaul/airwin2rack">Airwindows Consolidated</a> by Paul Walker and contributors. All MIT.</p>}
        <p><a href={notices}>Third-party license notices</a></p>
      </div>
    </details>
  )
}
